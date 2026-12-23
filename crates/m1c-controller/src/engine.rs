//! Motore del controller: corsa dei tasti e mouse → pad virtuale.
//!
//! Un solo task guidato dagli eventi: si sveglia quando un tasto si muove, e
//! gira a ritmo fisso (`TICK`) solo finché qualcosa cambia da sé (smoothing,
//! mouse che torna al centro). Da fermo non fa nulla.
//!
//! Non conosce la tastiera né i dispositivi: riceve [`Input`], scrive su un
//! [`PadSink`] e apre il mouse con una funzione che gli viene data. Così i test
//! lo fanno girare per intero con ingressi finti e tempo simulato.

use std::io;
use std::time::Duration;

use futures::future::BoxFuture;
use futures::stream::BoxStream;
use futures::{Stream, StreamExt};
use tokio::sync::{mpsc, watch};
use tokio::time::{interval, sleep_until, Instant, MissedTickBehavior};
use tracing::{info, warn};

use crate::mapper::Mapper;
use crate::mouse::{buttons_output, MouseFilter};
use crate::profile::Profile;
use crate::vpad::{PadSink, PadState, AXIS_MAX};

/// Ritmo del motore mentre qualcosa cambia da sé.
const TICK: Duration = Duration::from_millis(2);
/// Errori di scrittura consecutivi oltre i quali il pad virtuale è perso.
const MAX_ERRORS: u32 = 20;
/// Indice fisico di Esc: libera sempre il mouse. È letto dal sensore, quindi
/// funziona anche se Esc è stato rimappato.
pub const ESC: u8 = 0;
/// Un tasto di comando (Esc, cattura del mouse) scatta a 1 mm e si riarma sotto
/// 0,5 mm: sfiorarlo non basta.
const TRIGGER_RAW: u16 = 200;
const REARM_RAW: u16 = 100;
/// Esc tenuto premuto così a lungo spegne il controller: è la via d'uscita
/// quando l'interfaccia non si può raggiungere (gioco a schermo intero, schermata
/// di accesso) e i tasti assegnati non scrivono.
pub const ESC_HOLD: Duration = Duration::from_secs(2);

/// Ciò che arriva dalla tastiera.
#[derive(Clone, Debug, PartialEq)]
pub enum Input {
    Depth { index: u8, raw: u16 },
    /// Corsa di tutti i tasti, riletta al collegamento o dopo eventi persi: la
    /// tastiera manda solo i cambiamenti, un evento perso lascerebbe un tasto
    /// premuto per sempre.
    Snapshot(Vec<u16>),
    /// Tastiera staccata o in sospensione: tutto a riposo.
    Neutral,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MouseEvent {
    Motion { dx: i32, dy: i32 },
    /// 0 sinistro, 1 destro, 2 centrale.
    Button { which: usize, down: bool },
}

/// Eventi del mouse catturato; quando viene lasciato cadere il mouse torna al
/// sistema. Finisce quando il mouse viene staccato.
pub type MouseStream = BoxStream<'static, MouseEvent>;
/// Cattura il mouse. Può richiedere tempo (enumera i dispositivi).
pub type MouseOpener = Box<dyn FnMut() -> BoxFuture<'static, io::Result<MouseStream>> + Send>;

pub enum Command {
    Profile(Box<Profile>),
    Mouse(bool),
    Stop,
}

/// Perché il motore ha finito.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum End {
    /// `Stop`, o ingressi finiti.
    Stopped,
    /// Esc tenuto premuto.
    EscHeld,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum MouseStatus {
    #[default]
    Off,
    Captured,
    /// Liberato da Esc, dal tasto scelto o perché manca la tastiera o il mouse.
    Released,
    Error,
}

/// Situazione dal vivo, per l'interfaccia.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Live {
    /// La tastiera sta mandando la corsa dei tasti.
    pub ready: bool,
    pub pad: PadState,
    /// Stick prima di clamp e smoothing, −1..1.
    pub raw: (f32, f32),
    pub mouse: MouseStatus,
    /// Eventi dalla tastiera nell'ultimo secondo.
    pub rate: u32,
}

enum Mouse {
    Off,
    Opening(BoxFuture<'static, io::Result<MouseStream>>),
    On(MouseStream),
}

enum MouseStep {
    Opened(io::Result<MouseStream>),
    Event(MouseEvent),
    Lost,
}

/// Prossimo fatto del mouse; non finisce mai se non c'è nulla da aspettare.
async fn next_mouse(m: &mut Mouse) -> MouseStep {
    match m {
        Mouse::Off => std::future::pending().await,
        Mouse::Opening(f) => MouseStep::Opened(f.await),
        Mouse::On(s) => match s.next().await {
            Some(e) => MouseStep::Event(e),
            None => MouseStep::Lost,
        },
    }
}

/// Tasto che fa scattare un comando una volta per pressione.
#[derive(Default)]
struct Latch(bool);

impl Latch {
    fn fired(&mut self, raw: u16) -> bool {
        if raw >= TRIGGER_RAW && !self.0 {
            self.0 = true;
            return true;
        }
        if raw < REARM_RAW {
            self.0 = false;
        }
        false
    }
}

struct Engine {
    profile: Profile,
    mapper: Mapper,
    mouse: Mouse,
    filter: MouseFilter,
    right: (f32, f32),
    pressed: [bool; 3],
    status: MouseStatus,
    ready: bool,
    esc: Latch,
    /// Da quando Esc è premuto.
    esc_since: Option<Instant>,
    toggle: Latch,
    open_mouse: MouseOpener,
}

impl Engine {
    fn release_mouse(&mut self, status: MouseStatus) {
        let captured = !matches!(self.mouse, Mouse::Off);
        self.mouse = Mouse::Off;
        self.filter.reset();
        self.right = (0.0, 0.0);
        self.pressed = [false; 3];
        // "Liberato" ha senso solo se era catturato; spento ed errore valgono sempre.
        if captured || status != MouseStatus::Released {
            self.status = status;
        }
    }

    fn capture_mouse(&mut self) {
        // Senza la tastiera non ci sarebbe Esc per liberarlo.
        if self.ready && matches!(self.mouse, Mouse::Off) {
            self.mouse = Mouse::Opening((self.open_mouse)());
        }
    }

    fn input(&mut self, i: Input) {
        match i {
            Input::Depth { index, raw } => {
                self.ready = true;
                self.mapper.set_depth(index, raw);
                let esc = index == ESC && self.esc.fired(raw);
                if index == ESC {
                    self.esc_since = if self.esc.0 { self.esc_since.or_else(|| Some(Instant::now())) } else { None };
                }
                let toggle = Some(index) == self.profile.mouse.toggle_key && self.toggle.fired(raw);
                if (esc || toggle) && !matches!(self.mouse, Mouse::Off) {
                    info!("mouse liberato dalla tastiera");
                    self.release_mouse(MouseStatus::Released);
                } else if toggle {
                    self.capture_mouse();
                }
            }
            Input::Snapshot(raw) => {
                self.ready = true;
                self.mapper.set_all(&raw);
                if self.mapper.depth(ESC) < REARM_RAW {
                    self.esc_since = None; // il rilascio era fra gli eventi persi
                }
            }
            Input::Neutral => {
                self.ready = false;
                self.mapper.reset();
                self.esc = Latch::default();
                self.esc_since = None;
                self.toggle = Latch::default();
                self.release_mouse(MouseStatus::Released);
            }
        }
    }

    fn mouse_step(&mut self, s: MouseStep) {
        match s {
            MouseStep::Opened(Ok(stream)) if self.ready => {
                info!("mouse catturato: Esc lo libera");
                self.mouse = Mouse::On(stream);
                self.status = MouseStatus::Captured;
            }
            MouseStep::Opened(Ok(_)) => self.release_mouse(MouseStatus::Released),
            MouseStep::Opened(Err(e)) => {
                warn!("mouse non catturato: {e}");
                self.release_mouse(MouseStatus::Error);
            }
            MouseStep::Event(MouseEvent::Motion { dx, dy }) => self.filter.motion(dx, dy),
            MouseStep::Event(MouseEvent::Button { which, down }) => {
                if let Some(b) = self.pressed.get_mut(which) {
                    *b = down;
                }
            }
            MouseStep::Lost => {
                info!("mouse staccato");
                self.release_mouse(MouseStatus::Released);
            }
        }
    }

    fn mouse_moving(&self) -> bool {
        matches!(self.mouse, Mouse::On(_)) && !self.filter.idle()
    }

    /// Stato del pad: tastiera più mouse.
    fn pad(&mut self, dt_ms: f32) -> PadState {
        let mut s = self.mapper.compute(dt_ms);
        s.rx = (self.right.0 * AXIS_MAX as f32).round() as i32;
        s.ry = (self.right.1 * AXIS_MAX as f32).round() as i32;
        let (lt, rt, bits) = buttons_output(self.pressed, &self.profile.mouse.buttons);
        if lt {
            s.lt = AXIS_MAX;
        }
        if rt {
            s.rt = AXIS_MAX;
        }
        s.buttons |= bits;
        s
    }
}

/// Gira finché non riceve `Stop`, Esc non resta premuto [`ESC_HOLD`] o finiscono
/// gli ingressi. All'uscita il pad è a riposo. Errore solo se il pad virtuale non
/// accetta più eventi.
pub async fn run<S, P>(
    mut input: S,
    mut pad: P,
    open_mouse: MouseOpener,
    mut commands: mpsc::UnboundedReceiver<Command>,
    profile: Profile,
    live: watch::Sender<Live>,
) -> io::Result<End>
where
    S: Stream<Item = Input> + Unpin,
    P: PadSink,
{
    let mut e = Engine {
        mapper: Mapper::new(&profile),
        profile,
        mouse: Mouse::Off,
        filter: MouseFilter::new(),
        right: (0.0, 0.0),
        pressed: [false; 3],
        status: MouseStatus::Off,
        ready: false,
        esc: Latch::default(),
        esc_since: None,
        toggle: Latch::default(),
        open_mouse,
    };
    let mut tick = interval(TICK);
    tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut second = interval(Duration::from_secs(1));
    second.set_missed_tick_behavior(MissedTickBehavior::Delay);

    let mut emitted = PadState::default();
    let mut errors = 0;
    let (mut events, mut rate) = (0u32, 0u32);
    let mut last = Instant::now();
    let mut last_mouse = last;

    let end = loop {
        let settling = e.mapper.settling();
        let moving = e.mouse_moving();
        let esc_since = e.esc_since;
        tokio::select! {
            biased;
            c = commands.recv() => match c {
                Some(Command::Profile(p)) => {
                    if p.mouse.toggle_key != e.profile.mouse.toggle_key {
                        e.toggle = Latch::default();
                    }
                    e.mapper.set_profile(&p);
                    e.profile = *p;
                }
                Some(Command::Mouse(true)) => e.capture_mouse(),
                Some(Command::Mouse(false)) => e.release_mouse(MouseStatus::Off),
                Some(Command::Stop) | None => break End::Stopped,
            },
            i = input.next() => match i {
                Some(i) => {
                    events += 1;
                    e.input(i);
                }
                None => break End::Stopped,
            },
            m = next_mouse(&mut e.mouse) => e.mouse_step(m),
            _ = sleep_until(esc_since.unwrap_or(last) + ESC_HOLD), if esc_since.is_some() => {
                info!("Esc tenuto premuto: il controller si spegne");
                break End::EscHeld;
            }
            _ = tick.tick(), if settling || moving => {}
            _ = second.tick() => {
                rate = events;
                events = 0;
            }
        }

        let now = Instant::now();
        if e.mouse_moving() {
            let dt = ms(now - last_mouse);
            if dt >= 1.5 {
                // dopo una pausa il primo passo non deve contare tutto il tempo fermo
                e.right = e.filter.step(dt.min(8.0), &e.profile.mouse);
                last_mouse = now;
            }
        } else {
            last_mouse = now;
        }
        // Un bersaglio nuovo vale da adesso: il tempo passato fermi non conta.
        let dt = if settling { ms(now - last) } else { ms(now - last).min(1.0) };
        last = now;
        let state = e.pad(dt);
        if state != emitted {
            match pad.emit(&state) {
                Ok(()) => {
                    emitted = state;
                    errors = 0;
                }
                Err(err) => {
                    errors += 1;
                    if errors >= MAX_ERRORS {
                        return Err(err);
                    }
                }
            }
        }
        let new = Live { ready: e.ready, pad: emitted, raw: e.mapper.raw_stick(), mouse: e.status, rate };
        live.send_if_modified(|l| {
            let changed = *l != new;
            *l = new;
            changed
        });
    };

    e.release_mouse(MouseStatus::Off);
    if emitted != PadState::default() {
        pad.emit(&PadState::default())?;
    }
    live.send_replace(Live::default());
    Ok(end)
}

fn ms(d: Duration) -> f32 {
    d.as_secs_f32() * 1000.0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vpad::btn;
    use futures::FutureExt;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use tokio::task::JoinHandle;
    use tokio::time::sleep;

    const W: u8 = 14;
    const D: u8 = 21;
    const F: u8 = 27;
    const FULL: u16 = 700;

    #[derive(Clone, Default)]
    struct FakePad {
        states: Arc<Mutex<Vec<PadState>>>,
        broken: Arc<AtomicBool>,
    }
    impl PadSink for FakePad {
        fn emit(&mut self, s: &PadState) -> io::Result<()> {
            if self.broken.load(Ordering::SeqCst) {
                return Err(io::Error::other("rotto"));
            }
            self.states.lock().unwrap().push(*s);
            Ok(())
        }
    }

    struct Rig {
        input: mpsc::UnboundedSender<Input>,
        cmd: mpsc::UnboundedSender<Command>,
        pad: FakePad,
        live: watch::Receiver<Live>,
        mouse: Arc<Mutex<Option<mpsc::UnboundedSender<MouseEvent>>>>,
        opened: Arc<Mutex<u32>>,
        fail_mouse: Arc<AtomicBool>,
        task: JoinHandle<io::Result<End>>,
    }

    impl Rig {
        fn new(p: Profile) -> Self {
            let (input, mut irx) = mpsc::unbounded_channel();
            let (cmd, crx) = mpsc::unbounded_channel();
            let (ltx, live) = watch::channel(Live::default());
            let pad = FakePad::default();
            let mouse: Arc<Mutex<Option<mpsc::UnboundedSender<MouseEvent>>>> = Arc::default();
            let opened: Arc<Mutex<u32>> = Arc::default();
            let fail_mouse: Arc<AtomicBool> = Arc::default();
            let (m, o, f) = (mouse.clone(), opened.clone(), fail_mouse.clone());
            let opener: MouseOpener = Box::new(move || {
                *o.lock().unwrap() += 1;
                let (m, fail) = (m.clone(), f.load(Ordering::SeqCst));
                async move {
                    sleep(Duration::from_millis(50)).await;
                    if fail {
                        return Err(io::Error::other("occupato"));
                    }
                    let (tx, mut rx) = mpsc::unbounded_channel();
                    *m.lock().unwrap() = Some(tx);
                    Ok(futures::stream::poll_fn(move |cx| rx.poll_recv(cx)).boxed())
                }
                .boxed()
            });
            let stream = futures::stream::poll_fn(move |cx| irx.poll_recv(cx));
            let task = tokio::spawn(run(stream, pad.clone(), opener, crx, p, ltx));
            Self { input, cmd, pad, live, mouse, opened, fail_mouse, task }
        }
        fn key(&self, index: u8, raw: u16) {
            self.input.send(Input::Depth { index, raw }).unwrap();
        }
        fn mouse(&self, e: MouseEvent) -> bool {
            self.mouse.lock().unwrap().as_ref().is_some_and(|m| m.send(e).is_ok())
        }
        fn pad(&self) -> PadState {
            self.pad.states.lock().unwrap().last().copied().unwrap_or_default()
        }
        fn live(&self) -> Live {
            *self.live.borrow()
        }
    }

    async fn wait(ms: u64) {
        sleep(Duration::from_millis(ms)).await;
    }

    fn full_profile() -> Profile {
        Profile { stick_only: false, ..Default::default() }
    }

    #[tokio::test(start_paused = true)]
    async fn keys_reach_the_pad_and_stop_leaves_it_neutral() {
        let r = Rig::new(full_profile());
        r.key(W, FULL);
        r.key(F, FULL);
        wait(1).await;
        assert_eq!(r.pad().ly, -AXIS_MAX);
        assert_eq!(r.pad().buttons, btn::A);
        assert!(r.live().ready);
        r.cmd.send(Command::Stop).unwrap();
        assert_eq!(r.task.await.unwrap().unwrap(), End::Stopped);
        assert_eq!(*r.pad.states.lock().unwrap().last().unwrap(), PadState::default());
        assert_eq!(*r.live.borrow(), Live::default());
    }

    #[tokio::test(start_paused = true)]
    async fn unplugging_releases_everything_at_once() {
        let r = Rig::new(full_profile());
        r.key(W, FULL);
        r.key(F, FULL);
        wait(1).await;
        r.input.send(Input::Neutral).unwrap();
        wait(1).await;
        assert_eq!(r.pad(), PadState::default());
        assert!(!r.live().ready);
    }

    #[tokio::test(start_paused = true)]
    async fn a_snapshot_repairs_lost_events() {
        let r = Rig::new(full_profile());
        r.key(W, FULL);
        wait(1).await;
        // il rilascio di W si è perso; la rilettura dice che è premuto solo D
        let mut all = vec![0u16; 128];
        all[usize::from(D)] = FULL;
        r.input.send(Input::Snapshot(all)).unwrap();
        wait(1).await;
        assert_eq!((r.pad().lx, r.pad().ly), (AXIS_MAX, 0));
    }

    #[tokio::test(start_paused = true)]
    async fn smoothing_settles_without_new_events_then_sleeps() {
        let mut p = Profile::default();
        p.response.smoothing_ms = 10.0;
        let r = Rig::new(p);
        wait(5000).await; // il tempo passato fermi non deve far saltare lo stick
        r.key(W, FULL);
        wait(1).await;
        assert!(r.pad().ly > -AXIS_MAX / 3, "ly={}", r.pad().ly);
        wait(200).await;
        assert_eq!(r.pad().ly, -AXIS_MAX);
        r.key(W, 0);
        wait(200).await;
        assert_eq!(r.pad().ly, 0);
        let n = r.pad.states.lock().unwrap().len();
        wait(5000).await;
        assert_eq!(r.pad.states.lock().unwrap().len(), n);
    }

    #[tokio::test(start_paused = true)]
    async fn mouse_drives_the_right_stick_until_esc() {
        let r = Rig::new(Profile::default());
        // senza tastiera non si cattura: non ci sarebbe Esc
        r.cmd.send(Command::Mouse(true)).unwrap();
        wait(100).await;
        assert_eq!(*r.opened.lock().unwrap(), 0);
        r.key(W, 0);
        wait(1).await; // i comandi passano davanti agli eventi
        r.cmd.send(Command::Mouse(true)).unwrap();
        wait(100).await;
        assert_eq!(r.live().mouse, MouseStatus::Captured);
        for _ in 0..100 {
            assert!(r.mouse(MouseEvent::Motion { dx: 20, dy: 0 }));
            wait(2).await;
        }
        assert!(r.pad().rx > AXIS_MAX / 2, "rx={}", r.pad().rx);
        assert!(r.mouse(MouseEvent::Button { which: 0, down: true }));
        wait(1).await;
        assert_eq!(r.pad().lt, AXIS_MAX, "il clic sinistro è LT anche con solo stick");
        // sfiorare Esc non basta
        r.key(ESC, 150);
        wait(1).await;
        assert_eq!(r.live().mouse, MouseStatus::Captured);
        r.key(ESC, 300);
        wait(1).await;
        assert_eq!(r.live().mouse, MouseStatus::Released);
        assert_eq!(r.pad(), PadState::default(), "niente resta premuto");
        assert!(!r.mouse(MouseEvent::Motion { dx: 1, dy: 0 }), "il mouse è tornato al sistema");
    }

    #[tokio::test(start_paused = true)]
    async fn mouse_returns_to_center_when_still() {
        let r = Rig::new(Profile::default());
        r.key(W, 0);
        wait(1).await; // i comandi passano davanti agli eventi
        r.cmd.send(Command::Mouse(true)).unwrap();
        wait(100).await;
        r.mouse(MouseEvent::Motion { dx: 30, dy: -30 });
        wait(10).await;
        assert!(r.pad().rx > 0 && r.pad().ry < 0);
        wait(1500).await;
        assert_eq!((r.pad().rx, r.pad().ry), (0, 0));
        assert_eq!(r.live().mouse, MouseStatus::Captured);
    }

    #[tokio::test(start_paused = true)]
    async fn toggle_key_captures_and_releases_once_per_press() {
        let mut p = Profile::default();
        p.mouse.toggle_key = Some(72);
        let r = Rig::new(p);
        for raw in [50, 220, 190, 230, 500] {
            r.key(72, raw);
        }
        wait(100).await;
        assert_eq!(r.live().mouse, MouseStatus::Captured);
        assert_eq!(*r.opened.lock().unwrap(), 1, "una pressione, un solo scatto");
        r.key(72, 0);
        r.key(72, 400);
        wait(100).await;
        assert_eq!(r.live().mouse, MouseStatus::Released);
        assert_eq!(*r.opened.lock().unwrap(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn mouse_is_released_when_anything_goes_wrong() {
        // tastiera staccata mentre la cattura è in corso
        let r = Rig::new(Profile::default());
        r.key(W, 0);
        wait(1).await; // i comandi passano davanti agli eventi
        r.cmd.send(Command::Mouse(true)).unwrap();
        wait(10).await;
        r.input.send(Input::Neutral).unwrap();
        wait(100).await;
        assert_ne!(r.live().mouse, MouseStatus::Captured);
        // mouse occupato da un altro programma
        r.key(W, 0);
        wait(1).await;
        r.fail_mouse.store(true, Ordering::SeqCst);
        r.cmd.send(Command::Mouse(true)).unwrap();
        wait(100).await;
        assert_eq!(r.live().mouse, MouseStatus::Error);
        r.cmd.send(Command::Mouse(false)).unwrap();
        wait(10).await;
        assert_eq!(r.live().mouse, MouseStatus::Off);
        // mouse staccato
        r.fail_mouse.store(false, Ordering::SeqCst);
        r.cmd.send(Command::Mouse(true)).unwrap();
        wait(100).await;
        assert_eq!(r.live().mouse, MouseStatus::Captured);
        *r.mouse.lock().unwrap() = None;
        wait(10).await;
        assert_eq!(r.live().mouse, MouseStatus::Released);
    }

    #[tokio::test(start_paused = true)]
    async fn changing_profile_live_keeps_the_keys_held() {
        let r = Rig::new(full_profile());
        r.key(W, FULL);
        r.key(F, FULL);
        wait(1).await;
        assert_eq!(r.pad().buttons, btn::A);
        r.cmd.send(Command::Profile(Box::new(Profile::default()))).unwrap(); // solo stick
        wait(1).await;
        assert_eq!(r.pad().buttons, 0);
        assert_eq!(r.pad().ly, -AXIS_MAX);
    }

    #[tokio::test(start_paused = true)]
    async fn holding_esc_turns_everything_off() {
        let r = Rig::new(full_profile());
        r.key(F, FULL);
        // tocchi brevi, anche ripetuti, non bastano
        for _ in 0..5 {
            r.key(ESC, 500);
            wait(1500).await;
            r.key(ESC, 0);
            wait(100).await;
        }
        assert!(!r.task.is_finished());
        // un rilascio perso non deve spegnere da solo
        r.key(ESC, 500);
        wait(500).await;
        r.input.send(Input::Snapshot(vec![0; 128])).unwrap();
        wait(3000).await;
        assert!(!r.task.is_finished());
        r.key(ESC, 0);
        r.key(ESC, 300);
        wait(1000).await;
        r.key(ESC, 600); // la corsa cambia ma resta premuto
        wait(1100).await;
        assert_eq!(r.task.await.unwrap().unwrap(), End::EscHeld);
        assert_eq!(*r.pad.states.lock().unwrap().last().unwrap(), PadState::default());
    }

    #[tokio::test(start_paused = true)]
    async fn a_dead_pad_ends_with_an_error() {
        let r = Rig::new(Profile::default());
        r.pad.broken.store(true, Ordering::SeqCst);
        for i in 0..40u16 {
            r.key(W, 100 + i * 10);
        }
        assert!(r.task.await.unwrap().is_err());
    }
}

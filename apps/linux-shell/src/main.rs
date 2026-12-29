mod instance;
mod ipc;
mod notify;
mod server;
mod tray;

use gtk4::{gdk, gio, glib};
use std::{
    cell::RefCell,
    env, fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::Command,
    rc::Rc,
    thread,
};
use url::{Origin, Url};
use webkit6::{
    CookiePersistentStorage, HardwareAccelerationPolicy, NavigationAction,
    NavigationPolicyDecision, NetworkSession, PolicyDecisionType, Settings, WebView, prelude::*,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

const APP_ID: &str = "flesh-desktop";
const FILE_CHOOSER_SCHEMA: &str = "org.gtk.gtk4.Settings.FileChooser";
const OBSIDIAN: &str = "#0B0A0B";
const ICON: &[u8] = include_bytes!("../../web/icons/icon-512.png");
const HELP: &str = "FLESH — Linux desktop

Usage: flesh-desktop [--server URL] [PATH | flesh-pair://v1/...] ...

  --server URL   Connect to an HTTP(S) daemon and save it in ~/.config/flesh/desktop.json
  --version      Print the desktop version
  --help         Show this help

FLESH_SERVER_URL overrides the saved server. The default is http://127.0.0.1:8787.
A second launch for the same server opens its arguments in the existing window.
F5 or Ctrl+R reloads the page.
Set FLESH_DEVTOOLS=1 to enable WebKit developer tools.
Set FLESH_TRAY=1 (or \"tray\": true in desktop.json) for a tray icon. Closing the
window then hides it while a system tray is available.";

fn main() -> Result<()> {
    let mut args = env::args().skip(1);
    let mut server = None;
    let mut actions = Vec::new();
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "-h" | "--help" => {
                println!("{HELP}");
                return Ok(());
            }
            "-V" | "--version" => {
                let version = option_env!("FLESH_VERSION").unwrap_or(env!("CARGO_PKG_VERSION"));
                println!("{APP_ID} {version}");
                return Ok(());
            }
            "--server" => server = Some(args.next().ok_or("--server requires a URL")?),
            "--" => {
                actions.extend(args);
                break;
            }
            flag if flag.starts_with('-') => return Err(format!("Unknown option {flag}").into()),
            _ => actions.push(arg),
        }
    }

    // Nix installs the TLS backend outside GIO's default module directory.
    // WebKit's network process needs to inherit the same search path.
    if let Some(modules) = option_env!("FLESH_GIO_MODULES") {
        let mut paths = std::ffi::OsString::from(modules);
        if let Some(existing) = env::var_os("GIO_EXTRA_MODULES") {
            paths.push(":");
            paths.push(existing);
        }
        // SAFETY: startup is single-threaded, before GLib, GTK and the daemon.
        unsafe { env::set_var("GIO_EXTRA_MODULES", paths) };
    }
    load_gtk_schemas();
    glib::set_prgname(Some(APP_ID));
    glib::set_application_name("FLESH");
    let home = PathBuf::from(env::var_os("HOME").ok_or("HOME is unset")?);
    let url = server::configure(&home, server, env::var("FLESH_SERVER_URL").ok())?;
    // Relative paths belong to this process, not to the running instance.
    let actions = actions
        .iter()
        .map(|arg| server::resolve(arg))
        .collect::<Result<Vec<_>>>()?;

    // A plain gio::Application: GtkApplication would replace the Wayland
    // app_id with the bus name.
    let app = gio::Application::new(
        Some(&instance::bus_id(&url)),
        gio::ApplicationFlags::HANDLES_COMMAND_LINE,
    );
    let shell = Rc::new(Shell {
        home,
        url,
        window: RefCell::default(),
        error: RefCell::default(),
    });
    let handler = shell.clone();
    app.connect_command_line(move |app, command_line| {
        handler.launch(app, command_line);
        glib::ExitCode::SUCCESS
    });
    let mut arguments = vec![APP_ID.to_owned(), instance::startup_id()];
    arguments.extend(actions);
    let status = app.run_with_args(&arguments);
    if let Some(error) = shell.error.take() {
        return Err(error.into());
    }
    if status != glib::ExitCode::SUCCESS {
        // The running instance already printed the error to our stderr.
        std::process::exit(status.into());
    }
    Ok(())
}

/// Nix keeps GTK's settings schemas outside XDG_DATA_DIRS. GTK aborts the
/// process if the file chooser cannot find them.
fn load_gtk_schemas() {
    const VARIABLE: &str = "GSETTINGS_SCHEMA_DIR";
    // The Nix development shell sets this while building.
    let Some(directory) = option_env!("GSETTINGS_SCHEMAS_PATH")
        .into_iter()
        .flat_map(env::split_paths)
        .map(|path| path.join("glib-2.0/schemas"))
        .find(|path| {
            path.join(format!("{FILE_CHOOSER_SCHEMA}.gschema.xml"))
                .is_file()
        })
    else {
        return;
    };
    let existing = env::var_os(VARIABLE);
    let paths = existing.iter().flat_map(env::split_paths);
    let Ok(joined) = env::join_paths(paths.chain([directory])) else {
        return;
    };
    // GLib reads the variable once. Restore it so child processes never see it.
    // SAFETY: startup is single-threaded, before GTK and the daemon.
    unsafe {
        env::set_var(VARIABLE, joined);
        gio::SettingsSchemaSource::default();
        match existing {
            Some(value) => env::set_var(VARIABLE, value),
            None => env::remove_var(VARIABLE),
        }
    }
}

struct Shell {
    home: PathBuf,
    url: Url,
    window: RefCell<Option<gtk4::Window>>,
    /// Why the first launch failed.
    error: RefCell<Option<String>>,
}

impl Shell {
    /// Runs in the first instance for its own launch and every later one.
    fn launch(self: &Rc<Self>, app: &gio::Application, command_line: &gio::ApplicationCommandLine) {
        let mut arguments = command_line
            .arguments()
            .into_iter()
            .skip(1)
            .filter_map(|arg| arg.into_string().ok());
        let startup_id = arguments.next();
        let actions = arguments.collect();
        if let Some(window) = &*self.window.borrow() {
            instance::present(window, startup_id.as_deref());
        }

        // The window holds the application once it exists.
        let hold = app.hold();
        let (shell, app, command_line) = (self.clone(), app.clone(), command_line.clone());
        glib::spawn_future_local(async move {
            let _hold = hold;
            let (home, url) = (shell.home.clone(), shell.url.clone());
            let connected = gio::spawn_blocking(move || {
                server::connect(&home, &url, actions).map_err(|err| err.to_string())
            })
            .await
            .unwrap_or_else(|_| Err("Cannot connect to the server".into()));
            let result = connected.and_then(|()| {
                if shell.window.borrow().is_none() {
                    let window = open_window(&app, &shell.home, &shell.url)
                        .map_err(|err| err.to_string())?;
                    shell.window.replace(Some(window));
                }
                Ok(())
            });
            if let Err(error) = result {
                if command_line.is_remote() {
                    print_error(&command_line, &format!("Error: {error}\n"));
                    command_line.set_exit_code(glib::ExitCode::FAILURE);
                } else {
                    shell.error.replace(Some(error));
                }
            }
        });
    }
}

/// Print in the process that was launched. The safe binding needs GLib 2.80.
fn print_error(command_line: &gio::ApplicationCommandLine, message: &str) {
    let message = std::ffi::CString::new(message.replace('\0', "")).expect("no NUL bytes");
    // SAFETY: both pointers are valid C strings and the format takes one string.
    unsafe {
        gio::ffi::g_application_command_line_printerr(
            command_line.as_ptr(),
            c"%s".as_ptr(),
            message.as_ptr(),
        );
    }
}

fn open_window(app: &gio::Application, home: &Path, url: &Url) -> Result<gtk4::Window> {
    let origin = url.origin().ascii_serialization();
    let cache = home
        .join(".cache/flesh/webview")
        .join(origin.replace('/', "_"));
    fs::create_dir_all(&cache)?;
    fs::set_permissions(&cache, fs::Permissions::from_mode(0o700))?;
    gtk4::init()?;
    let directory = cache.to_str().ok_or("Invalid UTF-8 cache directory")?;
    let session = NetworkSession::new(Some(directory), Some(directory));
    if let Some(cookies) = session.cookie_manager() {
        cookies.set_persistent_storage(
            &format!("{directory}/cookies"),
            CookiePersistentStorage::Text,
        );
    }
    let settings = Settings::builder()
        .hardware_acceleration_policy(HardwareAccelerationPolicy::Always)
        .enable_webgl(true)
        .javascript_can_access_clipboard(true)
        .enable_developer_extras(env::var("FLESH_DEVTOOLS").as_deref() == Ok("1"))
        .build();
    // Let WebKit pace requestAnimationFrame at the display refresh rate.
    if let Some(features) = Settings::all_features() {
        for index in 0..features.length() {
            if let Some(feature) = features.get(index)
                && feature.identifier().as_deref() == Some("PreferPageRenderingUpdatesNear60FPS")
            {
                settings.set_feature_enabled(&feature, false);
                break;
            }
        }
    }
    // This setting was added in WebKitGTK 2.46.
    if settings
        .find_property("enable-2d-canvas-acceleration")
        .is_some()
    {
        settings.set_property("enable-2d-canvas-acceleration", true);
    }
    let context = webkit6::WebContext::new();
    notify::restore_permission(&context, &url.origin());
    let view = WebView::builder()
        .web_context(&context)
        .network_session(&session)
        .settings(&settings)
        .build();
    install_navigation_policy(&view, url.origin());
    let content = view
        .user_content_manager()
        .ok_or("Missing WebKit content manager")?;
    content.add_script(&webkit6::UserScript::new(
        "window.__fleshSaysGoodbye = true;",
        webkit6::UserContentInjectedFrames::TopFrame,
        webkit6::UserScriptInjectionTime::Start,
        &[],
        &[],
    ));
    if let Some(token) = server::owner_token(home, url) {
        let script = format!(
            "if (location.origin === {}) window.__fleshOwner = '{}';",
            serde_json::to_string(&origin)?,
            token
        );
        content.add_script(&webkit6::UserScript::new(
            &script,
            webkit6::UserContentInjectedFrames::TopFrame,
            webkit6::UserScriptInjectionTime::Start,
            &[],
            &[],
        ));
    }

    // A standalone GTK window uses the GLib program name for its Wayland app_id.
    // Let GSK pick Vulkan or GL and WebKit handle file inputs and DOM drops.
    let window = gtk4::Window::builder()
        .title("FLESH")
        .default_width(1340)
        .default_height(860)
        .width_request(640)
        .height_request(480)
        .child(&view)
        .build();
    install_mouse_navigation(&window, &view);
    install_reload_keys(&window, &view);
    install_theme_sync(&window, &view, url)?;
    let icon = gdk::Texture::from_bytes(&glib::Bytes::from_static(ICON))?;
    window.connect_realize(move |window| {
        if let Some(surface) = window.surface().and_downcast::<gdk::Toplevel>() {
            surface.set_icon_list(std::slice::from_ref(&icon));
        }
    });

    let connection = app
        .dbus_connection()
        .or_else(|| gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).ok());
    notify::install(&window, &view, url.origin(), connection.clone());
    view.load_uri(url.as_str());
    window.present();

    let tray = match connection {
        Some(connection) if server::tray_enabled(home, env::var("FLESH_TRAY").ok().as_deref()) => {
            tray::Tray::new(app, &window, &view, connection)
                .inspect_err(|err| eprintln!("Cannot create the tray icon: {err}"))
                .ok()
        }
        _ => None,
    };
    let hold = app.hold();
    let app = app.clone();
    quit_on_signals(&app, &view);
    window.connect_close_request(move |window| {
        let _hold = &hold;
        window.set_visible(false);
        if tray.as_ref().is_some_and(|tray| tray.can_hide()) {
            quit_if_silent(&app, window, &view);
        } else {
            quit(&app, &view);
        }
        glib::Propagation::Stop
    });
    Ok(window)
}

/// A page that hangs would still hang when the tray shows its window again, so then the program ends.
fn quit_if_silent(app: &gio::Application, window: &gtk4::Window, view: &WebView) {
    let answered = std::rc::Rc::new(std::cell::Cell::new(false));
    let answer = answered.clone();
    view.evaluate_javascript("1", None, None, gio::Cancellable::NONE, move |_| {
        answer.set(true)
    });
    let (app, window) = (app.clone(), window.clone());
    glib::timeout_add_local_once(std::time::Duration::from_secs(5), move || {
        if !answered.get() && !window.is_visible() {
            app.quit();
        }
    });
}

/// Ends the program after telling the page. A page that ends without this counts as crashed, and then
/// the workspace part to blame starts paused (`ui-web/embeds/component.js`). WebKit writes what the page
/// keeps to disk about every half a second, so this waits a little longer. A page that hangs hears nothing.
pub(crate) fn quit(app: &gio::Application, view: &WebView) {
    view.evaluate_javascript(
        "window.__fleshLeaving?.()",
        None,
        None,
        gio::Cancellable::NONE,
        |_| {},
    );
    let app = app.clone();
    glib::timeout_add_local_once(std::time::Duration::from_millis(900), move || app.quit());
}

/// Logging out ends programs with a signal. That is a normal end too.
fn quit_on_signals(app: &gio::Application, view: &WebView) {
    use std::ffi::{c_int, c_uint, c_void};
    unsafe extern "C" {
        // Part of GLib, but the bindings keep it in a crate of its own.
        fn g_unix_signal_add(
            signal: c_int,
            handler: unsafe extern "C" fn(*mut c_void) -> c_int,
            data: *mut c_void,
        ) -> c_uint;
    }
    unsafe extern "C" fn handler(data: *mut c_void) -> c_int {
        // SAFETY: `data` is the pair below, which is never freed.
        let (app, view) = unsafe { &*data.cast::<(gio::Application, WebView)>() };
        quit(app, view);
        1
    }
    for signal in [1, 2, 15] {
        let data = Box::into_raw(Box::new((app.clone(), view.clone())));
        // SAFETY: GLib calls the handler on this thread, from its main loop.
        unsafe { g_unix_signal_add(signal, handler, data.cast()) };
    }
}

fn same_origin(origin: &Origin, uri: &str) -> bool {
    Url::parse(uri).is_ok_and(|uri| uri.origin() == *origin)
}

#[test]
fn navigation_stays_on_the_origin() {
    let origin = Url::parse("http://127.0.0.1:8787").unwrap().origin();
    for target in ["http://127.0.0.1:8787/a", "about:srcdoc"] {
        assert!(navigate(&origin, target, false), "{target}");
    }
    for target in ["about:blank", "file:///etc/passwd", "https://example.org"] {
        assert!(!navigate(&origin, target, false), "{target}");
    }
}

#[test]
fn permissions_need_the_exact_origin() {
    let origin = Url::parse("http://127.0.0.1:8787").unwrap().origin();
    for uri in ["http://127.0.0.1:8787", "http://127.0.0.1:8787/a?b#c"] {
        assert!(same_origin(&origin, uri), "{uri}");
    }
    for uri in [
        "",
        "about:blank",
        "data:text/html,x",
        "file:///127.0.0.1:8787",
        "http://127.0.0.1",
        "http://127.0.0.1:87870",
        "https://127.0.0.1:8787",
        "http://localhost:8787",
        "http://127.0.0.1.example.org:8787",
        "http://127.0.0.1:8787@example.org",
    ] {
        assert!(!same_origin(&origin, uri), "{uri}");
    }
}

#[derive(Debug, Default, PartialEq)]
struct Theme {
    light: bool,
    no_gore: bool,
}

impl Theme {
    fn parse(data: &serde_json::Value) -> Option<Self> {
        if data.get("type")?.as_str()? != "theme" {
            return None;
        }
        Some(Self {
            light: data.get("light")?.as_bool()?,
            no_gore: data.get("no_gore")?.as_bool()?,
        })
    }

    fn background(&self) -> &'static str {
        match (self.light, self.no_gore) {
            (false, _) => OBSIDIAN,
            (true, false) => "#F5EFE6",
            (true, true) => "#F8F9FA",
        }
    }

    fn apply(&self, view: &WebView, css: &gtk4::CssProvider) {
        let bg = self.background();
        let fg = if self.light { OBSIDIAN } else { "#EFE8DF" };
        gtk4::Settings::for_display(&view.display())
            .set_gtk_application_prefer_dark_theme(!self.light);
        view.set_background_color(&gdk::RGBA::parse(bg).expect("constant theme color"));
        css.load_from_data(&format!(
            "window.flesh, window.flesh headerbar, window.flesh .titlebar {{
                background-image: none; background-color: {bg}; color: {fg};
            }}"
        ));
    }
}

fn install_theme_sync(window: &gtk4::Window, view: &WebView, url: &Url) -> Result<()> {
    window.add_css_class("flesh");
    let css = gtk4::CssProvider::new();
    gtk4::style_context_add_provider_for_display(
        &view.display(),
        &css,
        gtk4::STYLE_PROVIDER_PRIORITY_APPLICATION,
    );
    Theme::default().apply(view, &css);
    ipc::install(window, view, url, move |view, theme| {
        theme.apply(view, &css)
    })
}

#[test]
fn theme_messages() {
    for (light, no_gore, expected) in [
        (false, false, OBSIDIAN),
        (false, true, OBSIDIAN),
        (true, false, "#F5EFE6"),
        (true, true, "#F8F9FA"),
    ] {
        let msg = serde_json::json!({"type": "theme", "light": light, "no_gore": no_gore});
        assert_eq!(Theme::parse(&msg).unwrap().background(), expected);
    }
    for msg in [
        serde_json::json!({"type": "theme", "light": true}),
        serde_json::json!({"type": "theme", "light": 1, "no_gore": true}),
        serde_json::json!({"type": "other", "light": true, "no_gore": true}),
    ] {
        assert_eq!(Theme::parse(&msg), None);
    }
}

// Capture both halves before WebKit can navigate or synthesize DOM clicks.
fn install_mouse_navigation(window: &gtk4::Window, view: &WebView) {
    let events = gtk4::EventControllerLegacy::new();
    events.set_propagation_phase(gtk4::PropagationPhase::Capture);
    let view = view.downgrade();
    events.connect_event(move |_, event| {
        let Some(button) = event.downcast_ref::<gdk::ButtonEvent>() else {
            return glib::Propagation::Proceed;
        };
        let script = match button.button() {
            8 => "window.__fleshNav?.(-1)",
            9 => "window.__fleshNav?.(1)",
            _ => return glib::Propagation::Proceed,
        };
        if event.event_type() == gdk::EventType::ButtonPress
            && let Some(view) = view.upgrade()
        {
            view.evaluate_javascript(script, None, None, None::<&gio::Cancellable>, |_| {});
        }
        glib::Propagation::Stop
    });
    window.add_controller(events);
}

/// WebKit returns only the keys the page did not use, so Ctrl+R still searches
/// the shell history in a terminal.
fn install_reload_keys(window: &gtk4::Window, view: &WebView) {
    let keys = gtk4::EventControllerKey::new();
    keys.set_propagation_phase(gtk4::PropagationPhase::Bubble);
    let view = view.downgrade();
    keys.connect_key_pressed(move |_, key, _, modifiers| {
        if !is_reload_key(key, modifiers) {
            return glib::Propagation::Proceed;
        }
        if let Some(view) = view.upgrade() {
            view.reload_bypass_cache();
        }
        glib::Propagation::Stop
    });
    window.add_controller(keys);
}

fn is_reload_key(key: gdk::Key, modifiers: gdk::ModifierType) -> bool {
    let held = modifiers & gtk4::accelerator_get_default_mod_mask();
    match key {
        gdk::Key::F5 => held.is_empty(),
        gdk::Key::r | gdk::Key::R => held == gdk::ModifierType::CONTROL_MASK,
        _ => false,
    }
}

fn install_navigation_policy(view: &WebView, origin: Origin) {
    let popup_origin = origin.clone();
    view.connect_create(move |view, action| {
        open_popup(view, &popup_origin, action);
        None
    });
    view.connect_decide_policy(move |view, decision, kind| {
        let Some(navigation) = decision.downcast_ref::<NavigationPolicyDecision>() else {
            return false; // WebKit handles response policy.
        };
        if let Some(action) = navigation.navigation_action() {
            if kind == PolicyDecisionType::NewWindowAction {
                open_popup(view, &origin, &action);
            } else if allowed_target(&origin, &action).is_some() {
                return false;
            }
        }
        decision.ignore();
        true
    });
}

fn open_popup(view: &WebView, origin: &Origin, action: &NavigationAction) {
    if let Some(target) = allowed_target(origin, action) {
        // Finish rejecting the popup before navigating the original view.
        let view = view.downgrade();
        glib::idle_add_local_once(move || {
            if let Some(view) = view.upgrade() {
                view.load_uri(&target);
            }
        });
    }
}

fn allowed_target(origin: &Origin, action: &NavigationAction) -> Option<glib::GString> {
    let target = action.request()?.uri()?;
    navigate(origin, &target, action.is_user_gesture()).then_some(target)
}

fn navigate(origin: &Origin, target: &str, user_gesture: bool) -> bool {
    // The policy also covers subframes. Embeds are sandboxed srcdoc documents.
    if target == "about:srcdoc" {
        return true;
    }
    let Ok(url) = Url::parse(target) else {
        return false;
    };
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    if &url.origin() == origin {
        return true;
    }
    if !user_gesture {
        return false;
    }
    thread::spawn(
        move || match Command::new("xdg-open").arg(url.as_str()).status() {
            Ok(status) if status.success() => {}
            Ok(status) => eprintln!("xdg-open exited with {status}"),
            Err(err) => eprintln!("Cannot run xdg-open: {err}"),
        },
    );
    false
}

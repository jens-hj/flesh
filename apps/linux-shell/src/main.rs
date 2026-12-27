mod server;

use gtk4::{gdk, glib};
use std::{env, fs, os::unix::fs::PermissionsExt, path::PathBuf, process::Command, thread};
use url::{Origin, Url};
use webkit6::{
    CookiePersistentStorage, HardwareAccelerationPolicy, NavigationAction,
    NavigationPolicyDecision, NetworkSession, PolicyDecisionType, Settings, WebView, prelude::*,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

const APP_ID: &str = "flesh-desktop";
const OBSIDIAN: &str = "#0B0A0B";
const ICON: &[u8] = include_bytes!("../../web/icons/icon-512.png");
const HELP: &str = "FLESH — Linux desktop

Usage: flesh-desktop [--server URL] [PATH | flesh-pair://v1/...] ...

  --server URL   Connect to an HTTP(S) daemon and save it in ~/.config/flesh/desktop.json
  --version      Print the desktop version
  --help         Show this help

FLESH_SERVER_URL overrides the saved server. The default is http://127.0.0.1:8787.
Set FLESH_DEVTOOLS=1 to enable WebKit developer tools.";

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
    glib::set_prgname(Some(APP_ID));
    glib::set_application_name("FLESH");
    let home = PathBuf::from(env::var_os("HOME").ok_or("HOME is unset")?);
    let url = server::configure(&home, server, env::var("FLESH_SERVER_URL").ok())?;
    server::connect(&home, &url, actions)?;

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
    let view = WebView::builder()
        .network_session(&session)
        .settings(&settings)
        .build();
    install_navigation_policy(&view, url.origin());
    if let Some(token) = server::owner_token(&home, &url) {
        let script = format!(
            "if (location.origin === {}) window.__fleshOwner = '{}';",
            serde_json::to_string(&origin)?,
            token
        );
        view.user_content_manager()
            .ok_or("Missing WebKit content manager")?
            .add_script(&webkit6::UserScript::new(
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
    install_theme_sync(&window, &view)?;
    let icon = gdk::Texture::from_bytes(&glib::Bytes::from_static(ICON))?;
    window.connect_realize(move |window| {
        if let Some(surface) = window.surface().and_downcast::<gdk::Toplevel>() {
            surface.set_icon_list(std::slice::from_ref(&icon));
        }
    });

    let main_loop = glib::MainLoop::new(None, false);
    let on_close = main_loop.clone();
    window.connect_close_request(move |_| {
        on_close.quit();
        glib::Propagation::Proceed
    });
    view.load_uri(url.as_str());
    window.present();
    main_loop.run();
    Ok(())
}

#[derive(Debug, Default, PartialEq)]
struct Theme {
    light: bool,
    no_gore: bool,
}

impl Theme {
    fn parse(message: &str) -> Option<Self> {
        let data: serde_json::Value = serde_json::from_str(message).ok()?;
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

fn install_theme_sync(window: &gtk4::Window, view: &WebView) -> Result<()> {
    window.add_css_class("flesh");
    let css = gtk4::CssProvider::new();
    gtk4::style_context_add_provider_for_display(
        &view.display(),
        &css,
        gtk4::STYLE_PROVIDER_PRIORITY_APPLICATION,
    );
    Theme::default().apply(view, &css);
    let manager = view
        .user_content_manager()
        .ok_or("Missing WebKit content manager")?;
    let weak_view = view.downgrade();
    manager.connect_script_message_received(Some("ipc"), move |_, value| {
        if value.is_string()
            && let Some(theme) = Theme::parse(&value.to_str())
            && let Some(view) = weak_view.upgrade()
        {
            theme.apply(&view, &css);
        }
    });
    if !manager.register_script_message_handler("ipc", None) {
        return Err("Cannot register WebKit ipc handler".into());
    }
    // index.html sends a JSON string through the window.ipc API used by wry.
    manager.add_script(&webkit6::UserScript::new(
        "window.ipc = window.webkit.messageHandlers.ipc;",
        webkit6::UserContentInjectedFrames::TopFrame,
        webkit6::UserScriptInjectionTime::Start,
        &[],
        &[],
    ));
    Ok(())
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
        assert_eq!(
            Theme::parse(&msg.to_string()).unwrap().background(),
            expected
        );
    }
    for msg in [
        "invalid",
        r#"{"type":"theme","light":true}"#,
        r#"{"type":"theme","light":1,"no_gore":true}"#,
        r#"{"type":"other","light":true,"no_gore":true}"#,
    ] {
        assert_eq!(Theme::parse(msg), None);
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
            view.evaluate_javascript(script, None, None, None::<&gtk4::gio::Cancellable>, |_| {});
        }
        glib::Propagation::Stop
    });
    window.add_controller(events);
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

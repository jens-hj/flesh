mod server;

use gtk::{gdk, gdk_pixbuf::Pixbuf, glib, prelude::GtkWindowExt};
use std::{env, fs, path::PathBuf, process::Command, thread};
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    platform::unix::WindowExtUnix,
    window::{Theme, WindowBuilder},
};
use url::{Origin, Url};
use wry::{NewWindowResponse, WebContext, WebViewBuilder, WebViewBuilderExtUnix};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

const APP_ID: &str = "flesh-desktop";
const OBSIDIAN: (u8, u8, u8, u8) = (11, 10, 11, 255);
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

    let cache = home.join(".cache/flesh/webview");
    fs::create_dir_all(&cache)?;
    gtk::init()?;
    let event_loop = EventLoopBuilder::<String>::with_user_event().build();
    gdk::set_program_class(APP_ID);
    let window = WindowBuilder::new()
        .with_title("FLESH")
        .with_inner_size(LogicalSize::new(1340, 860))
        .with_min_inner_size(LogicalSize::new(640, 480))
        .with_theme(Some(Theme::Dark))
        .with_background_color(OBSIDIAN)
        .with_visible(false)
        .build(&event_loop)?;
    window
        .gtk_window()
        .set_icon(Some(&Pixbuf::from_read(ICON)?));

    let mut context = WebContext::new(Some(cache));
    let origin = url.origin();
    let popup_origin = origin.clone();
    let proxy = event_loop.create_proxy();
    let webview = WebViewBuilder::new_with_web_context(&mut context)
        .with_url(url.as_str())
        .with_background_color(OBSIDIAN)
        .with_devtools(env::var("FLESH_DEVTOOLS").as_deref() == Ok("1"))
        .with_clipboard(true)
        .with_navigation_handler(move |target| navigate(&origin, &target))
        .with_new_window_req_handler(move |target, _| {
            // Keep same-origin popups in the existing, policy-controlled view.
            if navigate(&popup_origin, &target) {
                let _ = proxy.send_event(target);
            }
            NewWindowResponse::Deny
        })
        // Leave file inputs and DOM drop events to WebKit and the WASM host.
        .build_gtk(window.default_vbox().ok_or("Missing GTK container")?)?;
    window.set_visible(true);

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                *control_flow = ControlFlow::Exit;
            }
            Event::UserEvent(target) => {
                if let Err(err) = webview.load_url(&target) {
                    eprintln!("Cannot open link: {err}");
                }
            }
            _ => {}
        }
    })
}

fn navigate(origin: &Origin, target: &str) -> bool {
    let Ok(url) = Url::parse(target) else {
        return false;
    };
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    if &url.origin() == origin {
        return true;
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

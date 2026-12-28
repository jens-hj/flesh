//! Web notifications, shown through org.freedesktop.Notifications.

use crate::{instance, same_origin};
use gtk4::{gio, glib, prelude::*};
use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    rc::Rc,
};
use url::Origin;
use webkit6::{
    Notification, NotificationPermissionRequest, SecurityOrigin, WebContext, WebView, prelude::*,
};

const NAME: &str = "org.freedesktop.Notifications";
const PATH: &str = "/org/freedesktop/Notifications";
// Installed as flesh.desktop and hicolor/*/apps/flesh.
const DESKTOP_ENTRY: &str = "flesh";

struct Entry {
    notification: Notification,
    /// Assigned once the notification server replies.
    server_id: Option<u32>,
}

struct Notifier {
    connection: gio::DBusConnection,
    window: glib::WeakRef<gtk4::Window>,
    /// Keyed by WebKit's notification ID.
    entries: RefCell<HashMap<u64, Entry>>,
    body_markup: Cell<Option<bool>>,
    activation_token: RefCell<Option<(u32, String)>>,
}

/// Without a session bus, WebKit's default handling stays in place.
pub fn install(
    window: &gtk4::Window,
    view: &WebView,
    origin: Origin,
    connection: Option<gio::DBusConnection>,
) {
    view.connect_permission_request(move |view, request| {
        if !request.is::<NotificationPermissionRequest>() {
            return false; // WebKit denies unhandled requests.
        }
        // WebKit only accepts notification requests from the page's own origin.
        if view.uri().is_some_and(|uri| same_origin(&origin, &uri)) {
            request.allow();
        } else {
            request.deny();
        }
        true
    });
    let Some(connection) = connection else {
        return;
    };
    let notifier = Rc::new(Notifier {
        connection,
        window: window.downgrade(),
        entries: RefCell::default(),
        body_markup: Cell::default(),
        activation_token: RefCell::default(),
    });
    let weak = Rc::downgrade(&notifier);
    let signals = notifier.connection.subscribe_to_signal(
        Some(NAME),
        Some(NAME),
        None,
        Some(PATH),
        None,
        gio::DBusSignalFlags::NONE,
        move |signal| {
            if let Some(notifier) = weak.upgrade() {
                notifier.server_signal(signal.signal_name, signal.parameters);
            }
        },
    );
    view.connect_show_notification(move |_, notification| {
        let _subscribed = &signals;
        notifier.show(notification);
        true
    });
}

/// WebKit forgets grants on exit. Restore the grant for the FLESH origin so
/// that notifications work without asking for permission after every launch.
pub fn restore_permission(context: &WebContext, origin: &Origin) {
    let origin = SecurityOrigin::for_uri(&origin.ascii_serialization());
    context.connect_initialize_notification_permissions(move |context| {
        context.initialize_notification_permissions(&[&origin], &[]);
    });
}

impl Notifier {
    fn show(self: &Rc<Self>, notification: &Notification) {
        let id = notification.id();
        self.entries.borrow_mut().insert(
            id,
            Entry {
                notification: notification.clone(),
                server_id: None,
            },
        );

        // WebKit also closes an older notification with the same tag.
        let weak = Rc::downgrade(self);
        notification.connect_closed(move |_| {
            if let Some(notifier) = weak.upgrade() {
                let entry = notifier.entries.borrow_mut().remove(&id);
                if let Some(server_id) = entry.and_then(|entry| entry.server_id) {
                    notifier.close(server_id);
                }
            }
        });

        let title = notification.title().unwrap_or_default();
        let body = notification.body().unwrap_or_default();
        let notifier = self.clone();
        glib::spawn_future_local(async move {
            match notifier.send(&title, &body).await {
                Ok(server_id) => {
                    if let Some(entry) = notifier.entries.borrow_mut().get_mut(&id) {
                        entry.server_id = Some(server_id);
                        return;
                    }
                    // The page closed it before the server replied.
                    notifier.close(server_id);
                }
                Err(err) => {
                    eprintln!("Cannot show a desktop notification: {err}");
                    notifier.entries.borrow_mut().remove(&id);
                }
            }
        });
    }

    async fn send(&self, title: &str, body: &str) -> Result<u32, glib::Error> {
        if self.body_markup.get().is_none() {
            let reply = self.call("GetCapabilities", None, "(as)").await?;
            let (capabilities,) = reply.get::<(Vec<String>,)>().unwrap_or_default();
            self.body_markup
                .set(Some(capabilities.iter().any(|c| c == "body-markup")));
        }
        let body = if self.body_markup.get() == Some(true) {
            glib::markup_escape_text(body)
        } else {
            body.into()
        };
        let hints = HashMap::from([("desktop-entry", DESKTOP_ENTRY.to_variant())]);
        let parameters = (
            "FLESH",
            0u32,          // replaces nothing
            DESKTOP_ENTRY, // icon name
            title,
            body.as_str(),
            vec!["default", "Open"],
            hints,
            -1i32, // server default expiry
        )
            .to_variant();
        let reply = self.call("Notify", Some(&parameters), "(u)").await?;
        Ok(reply.child_value(0).get().unwrap_or_default())
    }

    async fn call(
        &self,
        method: &str,
        parameters: Option<&glib::Variant>,
        reply: &str,
    ) -> Result<glib::Variant, glib::Error> {
        self.connection
            .call_future(
                Some(NAME),
                PATH,
                NAME,
                method,
                parameters,
                Some(glib::VariantTy::new(reply).expect("constant type")),
                gio::DBusCallFlags::NONE,
                -1,
            )
            .await
    }

    fn close(&self, server_id: u32) {
        self.connection.call(
            Some(NAME),
            PATH,
            NAME,
            "CloseNotification",
            Some(&(server_id,).to_variant()),
            None,
            gio::DBusCallFlags::NONE,
            -1,
            gio::Cancellable::NONE,
            |_| {}, // It may already be gone.
        );
    }

    fn find(&self, server_id: u32) -> Option<(u64, Notification)> {
        self.entries
            .borrow()
            .iter()
            .find(|(_, entry)| entry.server_id == Some(server_id))
            .map(|(id, entry)| (*id, entry.notification.clone()))
    }

    fn server_signal(&self, signal: &str, parameters: &glib::Variant) {
        match signal {
            // Sent just before ActionInvoked. Lets Wayland move focus here.
            "ActivationToken" => {
                if let Some((server_id, token)) = parameters.get::<(u32, String)>()
                    && self.find(server_id).is_some()
                {
                    self.activation_token.replace(Some((server_id, token)));
                }
            }
            "ActionInvoked" => {
                if let Some((server_id, action)) = parameters.get::<(u32, String)>()
                    && action == "default"
                    && let Some((_, notification)) = self.find(server_id)
                {
                    let token = self
                        .activation_token
                        .take()
                        .filter(|(id, _)| *id == server_id)
                        .map(|(_, token)| token);
                    if let Some(window) = self.window.upgrade() {
                        instance::present(&window, token.as_deref());
                    }
                    notification.clicked();
                }
            }
            "NotificationClosed" => {
                if let Some((server_id, _reason)) = parameters.get::<(u32, u32)>()
                    && let Some((id, notification)) = self.find(server_id)
                {
                    self.entries.borrow_mut().remove(&id);
                    notification.close();
                }
            }
            _ => {}
        }
    }
}

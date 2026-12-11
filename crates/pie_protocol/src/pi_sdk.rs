//! Pi SDK payloads that the wire carries verbatim.
//!
//! The SDK types are large unions that gain fields between minor releases. The protocol keeps
//! them opaque so an added field never breaks a Rust client; only the envelope around them is
//! validated.

use serde::{Deserialize, Serialize};
use serde_json::Value;

// XXX: keep these payloads opaque until the UI needs specific fields. Promote only those
// fields to typed accessors in this module instead of mirroring the whole SDK union: the
// TypeBox schemas leave these payloads unvalidated, so a full mirror has no contract to check
// against.

/// Defines one opaque SDK payload with its JSON conversions.
macro_rules! opaque_payload {
    ($(#[$attribute:meta])* $name:ident) => {
        $(#[$attribute])*
        #[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
        #[serde(transparent)]
        pub struct $name(Value);

        impl $name {
            /// Borrows the raw payload.
            #[must_use]
            pub fn as_value(&self) -> &Value {
                &self.0
            }

            /// Unwraps the owned payload.
            #[must_use]
            pub fn into_value(self) -> Value {
                self.0
            }
        }

        impl From<Value> for $name {
            fn from(value: Value) -> Self {
                Self(value)
            }
        }
    };
}

opaque_payload!(
    /// One image attachment, carried verbatim from `pi-ai`.
    ImageContent
);

opaque_payload!(
    /// Estimated context usage, carried verbatim from `pi-coding-agent`.
    ContextUsage
);

opaque_payload!(
    /// Assistant message that is still streaming, carried verbatim from `pi-ai`.
    SessionLiveMessage
);

opaque_payload!(
    /// One session event, carried verbatim from the SDK JSON event shape.
    SessionEvent
);

opaque_payload!(
    /// One append-only session entry, carried verbatim from the SDK.
    SessionEntry
);

opaque_payload!(
    /// One extension UI request, carried verbatim from the SDK RPC protocol.
    SessionUiRequest
);

opaque_payload!(
    /// Extension dialog that stays pending until a client answers it.
    SessionUiDialogRequest
);

impl SessionEntry {
    /// Entry id, or `None` when the payload carries none.
    #[must_use]
    pub fn id(&self) -> Option<&str> {
        self.as_value().get("id")?.as_str()
    }

    /// Id of the entry this one follows in the session tree, or `None` when absent.
    #[must_use]
    pub fn parent_id(&self) -> Option<&str> {
        self.as_value().get("parentId")?.as_str()
    }

    /// Entry timestamp as the SDK serialized it, or `None` when absent.
    #[must_use]
    pub fn timestamp(&self) -> Option<&str> {
        self.as_value().get("timestamp")?.as_str()
    }
}

impl SessionEvent {
    /// Event type tag, or `None` when the payload carries none.
    #[must_use]
    pub fn event_type(&self) -> Option<&str> {
        self.as_value().get("type")?.as_str()
    }
}

impl SessionUiDialogRequest {
    /// Dialog id, or `None` when the payload carries none.
    #[must_use]
    pub fn id(&self) -> Option<&str> {
        self.as_value().get("id")?.as_str()
    }

    /// Dialog method, or `None` when the payload carries none.
    #[must_use]
    pub fn method(&self) -> Option<&str> {
        self.as_value().get("method")?.as_str()
    }
}

impl SessionUiRequest {
    /// Request id, or `None` when the payload carries none.
    #[must_use]
    pub fn id(&self) -> Option<&str> {
        self.as_value().get("id")?.as_str()
    }

    /// Request method, or `None` when the payload carries none.
    #[must_use]
    pub fn method(&self) -> Option<&str> {
        self.as_value().get("method")?.as_str()
    }
}

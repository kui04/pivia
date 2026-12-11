//! Session command and extension UI response payloads.

use std::error::Error;
use std::fmt::{self, Display, Formatter};
use std::str::FromStr;

use serde::de::{self, MapAccess, Visitor};
use serde::ser::SerializeStruct;
use serde::{Deserialize, Deserializer, Serialize, Serializer};

use super::state::{SessionModelInfo, SessionThinkingLevel};
use crate::pi_sdk::ImageContent;

/// Outcome of an accepted prompt.
#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PromptDisposition {
    /// The runtime handled the prompt without starting a run.
    Handled,
    /// The prompt was queued behind the current run.
    Queued,
    /// The prompt started a run.
    Started,
}

/// Outcome of a queued steer or follow-up message.
#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum QueuedInputDisposition {
    /// The runtime handled the message immediately.
    Handled,
    /// The message waits in the queue.
    Queued,
}

/// How a prompt behaves while a run is streaming.
#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StreamingBehavior {
    /// Steer the running turn.
    Steer,
    /// Queue the prompt as a follow-up.
    FollowUp,
}

/// Display name of one session.
///
/// The Pi SDK trims the value and rejects a name of only whitespace; the wire pattern is `\S`.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct SessionName(String);

impl SessionName {
    /// Validates and wraps one name.
    ///
    /// # Errors
    ///
    /// Returns [`InvalidSessionName`] when the name has no non-whitespace character.
    pub fn new(value: impl Into<String>) -> Result<Self, InvalidSessionName> {
        let value = value.into();
        if crate::serde_helpers::has_non_whitespace(&value) {
            Ok(Self(value))
        } else {
            Err(InvalidSessionName)
        }
    }

    /// Borrows the name.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl Display for SessionName {
    fn fmt(&self, f: &mut Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl AsRef<str> for SessionName {
    fn as_ref(&self) -> &str {
        self.as_str()
    }
}

impl TryFrom<String> for SessionName {
    type Error = InvalidSessionName;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        Self::new(value)
    }
}

impl FromStr for SessionName {
    type Err = InvalidSessionName;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        if crate::serde_helpers::has_non_whitespace(s) {
            Ok(Self(s.to_owned()))
        } else {
            Err(InvalidSessionName)
        }
    }
}

impl Serialize for SessionName {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        serializer.serialize_str(self.as_str())
    }
}

impl<'de> Deserialize<'de> for SessionName {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        let value = crate::serde_helpers::non_whitespace_string(deserializer)?;
        Ok(Self(value))
    }
}

/// Why a session name was rejected.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct InvalidSessionName;

impl Display for InvalidSessionName {
    fn fmt(&self, f: &mut Formatter<'_>) -> fmt::Result {
        f.write_str("session name must contain a non-whitespace character")
    }
}

impl Error for InvalidSessionName {}

/// One client command for an open session.
#[expect(
    clippy::empty_enum_variants_with_brackets,
    reason = "an empty struct variant makes deny_unknown_fields reject extra keys"
)]
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(tag = "type", deny_unknown_fields, rename_all = "snake_case")]
#[serde(rename_all_fields = "camelCase")]
pub enum SessionCommand {
    /// Abort the running turn.
    Abort {},
    /// Drop every queued message.
    ClearQueue {},
    /// Compact the session, optionally with extra instructions.
    Compact {
        /// Extra instructions for the summarizer.
        #[serde(
            default,
            deserialize_with = "crate::serde_helpers::optional_not_null",
            skip_serializing_if = "Option::is_none"
        )]
        custom_instructions: Option<String>,
    },
    /// Queue a follow-up message.
    FollowUp {
        /// Image attachments.
        #[serde(
            default,
            deserialize_with = "crate::serde_helpers::optional_not_null",
            skip_serializing_if = "Option::is_none"
        )]
        images: Option<Vec<ImageContent>>,
        /// Message text.
        #[serde(deserialize_with = "crate::serde_helpers::non_empty_string")]
        message: String,
    },
    /// Start a run, or queue one while streaming.
    Prompt {
        /// Image attachments.
        #[serde(
            default,
            deserialize_with = "crate::serde_helpers::optional_not_null",
            skip_serializing_if = "Option::is_none"
        )]
        images: Option<Vec<ImageContent>>,
        /// Message text.
        #[serde(deserialize_with = "crate::serde_helpers::non_empty_string")]
        message: String,
        /// Behavior while a run is streaming.
        #[serde(
            default,
            deserialize_with = "crate::serde_helpers::optional_not_null",
            skip_serializing_if = "Option::is_none"
        )]
        streaming_behavior: Option<StreamingBehavior>,
    },
    /// Select a model.
    SetModel {
        /// Model id within its provider.
        #[serde(deserialize_with = "crate::serde_helpers::non_empty_string")]
        model_id: String,
        /// Provider id.
        #[serde(deserialize_with = "crate::serde_helpers::non_empty_string")]
        provider: String,
    },
    /// Rename the session.
    SetSessionName {
        /// New display name.
        name: SessionName,
    },
    /// Select a reasoning depth.
    SetThinkingLevel {
        /// Reasoning depth.
        level: SessionThinkingLevel,
    },
    /// Queue a steering message.
    Steer {
        /// Image attachments.
        #[serde(
            default,
            deserialize_with = "crate::serde_helpers::optional_not_null",
            skip_serializing_if = "Option::is_none"
        )]
        images: Option<Vec<ImageContent>>,
        /// Message text.
        #[serde(deserialize_with = "crate::serde_helpers::non_empty_string")]
        message: String,
    },
}

/// Result of one accepted command.
#[expect(
    clippy::empty_enum_variants_with_brackets,
    reason = "an empty struct variant makes deny_unknown_fields reject extra keys"
)]
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(tag = "type", deny_unknown_fields, rename_all = "snake_case")]
#[serde(rename_all_fields = "camelCase")]
pub enum SessionCommandResponse {
    /// The run was aborted.
    Abort {},
    /// The queue was dropped.
    ClearQueue {
        /// Follow-up messages that remained queued.
        follow_up: Vec<String>,
        /// Steering messages that remained queued.
        steering: Vec<String>,
    },
    /// The compaction started.
    Compact {},
    /// The follow-up message was accepted.
    FollowUp {
        /// Whether the message was handled or queued.
        disposition: QueuedInputDisposition,
    },
    /// The prompt was accepted.
    Prompt {
        /// Whether the prompt was handled, queued, or started a run.
        disposition: PromptDisposition,
    },
    /// The model changed.
    SetModel {
        /// Selected model.
        model: SessionModelInfo,
    },
    /// The session was renamed.
    SetSessionName {},
    /// The reasoning depth changed.
    SetThinkingLevel {},
    /// The steering message was accepted.
    Steer {
        /// Whether the message was handled or queued.
        disposition: QueuedInputDisposition,
    },
}

/// Answer to one extension dialog, carried verbatim from the Pi SDK RPC protocol.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum SessionUiResponse {
    /// The dialog was cancelled.
    Cancelled {
        /// Dialog id that was answered.
        id: String,
    },
    /// A confirmation dialog was answered.
    Confirmed {
        /// Answer to the confirmation.
        confirmed: bool,
        /// Dialog id that was answered.
        id: String,
    },
    /// A dialog was answered with a text value.
    Value {
        /// Dialog id that was answered.
        id: String,
        /// Answer text.
        value: String,
    },
}

impl Serialize for SessionUiResponse {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        let mut response = serializer.serialize_struct("SessionUiResponse", 3)?;
        response.serialize_field("type", "extension_ui_response")?;
        match self {
            Self::Cancelled { id } => {
                response.serialize_field("id", id)?;
                response.serialize_field("cancelled", &true)?;
            }
            Self::Confirmed { confirmed, id } => {
                response.serialize_field("id", id)?;
                response.serialize_field("confirmed", confirmed)?;
            }
            Self::Value { id, value } => {
                response.serialize_field("id", id)?;
                response.serialize_field("value", value)?;
            }
        }
        response.end()
    }
}

impl<'de> Deserialize<'de> for SessionUiResponse {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        #[derive(Deserialize)]
        #[serde(field_identifier, rename_all = "snake_case")]
        enum Field {
            Cancelled,
            Confirmed,
            Id,
            Type,
            Value,
        }

        struct ResponseVisitor;

        impl<'de> Visitor<'de> for ResponseVisitor {
            type Value = SessionUiResponse;

            fn expecting(&self, formatter: &mut Formatter<'_>) -> fmt::Result {
                formatter.write_str("an extension UI response")
            }

            fn visit_map<A>(self, mut map: A) -> Result<Self::Value, A::Error>
            where
                A: MapAccess<'de>,
            {
                let mut cancelled = None;
                let mut confirmed = None;
                let mut id: Option<String> = None;
                let mut kind: Option<String> = None;
                let mut value = None;
                while let Some(field) = map.next_key::<Field>()? {
                    match field {
                        Field::Cancelled => {
                            if cancelled.is_some() {
                                return Err(de::Error::duplicate_field("cancelled"));
                            }
                            cancelled = Some(map.next_value::<bool>()?);
                        }
                        Field::Confirmed => {
                            if confirmed.is_some() {
                                return Err(de::Error::duplicate_field("confirmed"));
                            }
                            confirmed = Some(map.next_value::<bool>()?);
                        }
                        Field::Id => {
                            if id.is_some() {
                                return Err(de::Error::duplicate_field("id"));
                            }
                            id = Some(map.next_value()?);
                        }
                        Field::Type => {
                            if kind.is_some() {
                                return Err(de::Error::duplicate_field("type"));
                            }
                            kind = Some(map.next_value()?);
                        }
                        Field::Value => {
                            if value.is_some() {
                                return Err(de::Error::duplicate_field("value"));
                            }
                            value = Some(map.next_value()?);
                        }
                    }
                }
                let kind = kind.ok_or_else(|| de::Error::missing_field("type"))?;
                if kind != "extension_ui_response" {
                    return Err(de::Error::unknown_variant(
                        &kind,
                        &["extension_ui_response"],
                    ));
                }
                let id = id.ok_or_else(|| de::Error::missing_field("id"))?;
                if id.is_empty() {
                    return Err(de::Error::custom("id must not be empty"));
                }
                match (cancelled, confirmed, value) {
                    (Some(true), None, None) => Ok(SessionUiResponse::Cancelled { id }),
                    (None, Some(confirmed), None) => {
                        Ok(SessionUiResponse::Confirmed { confirmed, id })
                    }
                    (None, None, Some(value)) => Ok(SessionUiResponse::Value { id, value }),
                    (Some(false), None, None) => Err(de::Error::custom("cancelled must be true")),
                    (None, None, None) => Err(de::Error::custom(
                        "exactly one of cancelled, confirmed, or value is required",
                    )),
                    _ => Err(de::Error::custom(
                        "exactly one of cancelled, confirmed, or value is allowed",
                    )),
                }
            }
        }

        deserializer.deserialize_map(ResponseVisitor)
    }
}

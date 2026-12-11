//! Wire identifiers with their format rules.

use std::borrow::Borrow;
use std::error::Error;
use std::fmt::{self, Display, Formatter};
use std::str::FromStr;

use serde::{Deserialize, Serialize, Serializer};

/// Failure of an id's wire-format validation.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct IdError(IdErrorKind);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum IdErrorKind {
    Boundary,
    Character,
    Empty,
}

impl IdError {
    const fn boundary() -> Self {
        Self(IdErrorKind::Boundary)
    }

    const fn character() -> Self {
        Self(IdErrorKind::Character)
    }

    const fn empty() -> Self {
        Self(IdErrorKind::Empty)
    }
}

impl Display for IdError {
    fn fmt(&self, f: &mut Formatter<'_>) -> fmt::Result {
        f.write_str(match self.0 {
            IdErrorKind::Boundary => "id must start and end with an ASCII letter or digit",
            IdErrorKind::Character => {
                "id may contain only ASCII letters, digits, '.', '_', and '-'"
            }
            IdErrorKind::Empty => "id must not be empty",
        })
    }
}

impl Error for IdError {}

/// Defines one validated string id with its wire conversions.
macro_rules! define_id {
    ($(#[$attribute:meta])* $name:ident, $validate:ident) => {
        $(#[$attribute])*
        #[derive(Clone, Debug, Deserialize, Eq, Hash, Ord, PartialEq, PartialOrd)]
        #[serde(try_from = "String")]
        pub struct $name(String);

        impl $name {
            /// Validates and wraps one id.
            ///
            /// # Errors
            ///
            /// Returns [`IdError`] when the value breaks this id's wire format.
            pub fn parse(value: impl Into<String>) -> Result<Self, IdError> {
                let value = value.into();
                $validate(&value)?;
                Ok(Self(value))
            }

            /// Borrows the id as a string slice.
            #[must_use]
            pub fn as_str(&self) -> &str {
                &self.0
            }

            /// Unwraps the id into its owned string.
            #[must_use]
            pub fn into_string(self) -> String {
                self.0
            }
        }

        impl TryFrom<String> for $name {
            type Error = IdError;

            fn try_from(value: String) -> Result<Self, Self::Error> {
                $validate(&value)?;
                Ok(Self(value))
            }
        }

        impl FromStr for $name {
            type Err = IdError;

            fn from_str(s: &str) -> Result<Self, Self::Err> {
                $validate(s)?;
                Ok(Self(s.to_owned()))
            }
        }

        impl AsRef<str> for $name {
            fn as_ref(&self) -> &str {
                self.as_str()
            }
        }

        impl Borrow<str> for $name {
            fn borrow(&self) -> &str {
                self.as_str()
            }
        }

        impl Display for $name {
            fn fmt(&self, f: &mut Formatter<'_>) -> fmt::Result {
                f.write_str(self.as_str())
            }
        }

        impl Serialize for $name {
            fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
            where
                S: Serializer,
            {
                serializer.serialize_str(self.as_str())
            }
        }
    };
}

define_id!(
    /// Session identifier, borrowed from the Pi SDK.
    ///
    /// The pattern mirrors `assertValidSessionId` in the Pi session manager: non-empty, only
    /// ASCII letters, digits, `.`, `_`, and `-`, and the first and last character must be
    /// alphanumeric. A validated id therefore cannot be `..` or contain a path separator.
    SessionId,
    validate_session_id
);

define_id!(
    /// Stable unique identifier of a Pie server instance, used to namespace client caches.
    HostId,
    validate_non_empty
);

define_id!(
    /// Correlation identifier attached to client WebSocket requests and their replies.
    WsRequestId,
    validate_non_empty
);

define_id!(
    /// Opaque session entry id, borrowed from the SDK entry base type.
    SessionEntryId,
    validate_non_empty
);

define_id!(
    /// Version of the entry shapes that a transcript carries.
    ///
    /// A newer SDK can migrate a session file and keep its entry ids while changing entry
    /// shapes, so a client echoes the value it cached and replaces its transcript when it
    /// changes. The schema pins no format: a tab left open across an upgrade degrades to
    /// `mode: "full"`.
    SessionEntriesVersion,
    validate_non_empty
);

/// Path parameters shared by every session route that carries `:id`.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SessionPathParams {
    /// Session id from the `:id` segment.
    pub id: SessionId,
}

fn validate_non_empty(value: &str) -> Result<(), IdError> {
    if value.is_empty() {
        Err(IdError::empty())
    } else {
        Ok(())
    }
}

fn validate_session_id(value: &str) -> Result<(), IdError> {
    let bytes = value.as_bytes();
    let Some((&first, rest)) = bytes.split_first() else {
        return Err(IdError::empty());
    };
    let Some((&last, middle)) = rest.split_last() else {
        return if first.is_ascii_alphanumeric() {
            Ok(())
        } else {
            Err(IdError::boundary())
        };
    };
    if !first.is_ascii_alphanumeric() || !last.is_ascii_alphanumeric() {
        return Err(IdError::boundary());
    }
    if middle
        .iter()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(*byte, b'.' | b'_' | b'-'))
    {
        Ok(())
    } else {
        Err(IdError::character())
    }
}

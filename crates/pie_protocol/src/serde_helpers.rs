//! Serde adapters that enforce the wire rules encoded by the `TypeBox` schemas.

use serde::{Deserialize, Deserializer, Serialize, Serializer, de};

/// A JSON boolean that must equal the expected literal.
///
/// `TypeBox` pins fields such as `authenticated` to `true` or `false`; this type rejects the
/// other value in both directions of the wire.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct BoolLiteral<const EXPECTED: bool>;

impl<const EXPECTED: bool> Serialize for BoolLiteral<EXPECTED> {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        serializer.serialize_bool(EXPECTED)
    }
}

impl<'de, const EXPECTED: bool> Deserialize<'de> for BoolLiteral<EXPECTED> {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        if bool::deserialize(deserializer)? == EXPECTED {
            Ok(Self)
        } else {
            Err(de::Error::custom(format_args!("expected {EXPECTED}")))
        }
    }
}

/// Deserializes a string and rejects the empty string.
pub(crate) fn non_empty_string<'de, D>(deserializer: D) -> Result<String, D::Error>
where
    D: Deserializer<'de>,
{
    let value = String::deserialize(deserializer)?;
    if value.is_empty() {
        Err(de::Error::custom("string must not be empty"))
    } else {
        Ok(value)
    }
}

/// Deserializes a present optional field and rejects JSON `null`.
///
/// Pair with `#[serde(default)]`: an absent key stays `None`, while `null` is not a value of
/// the field.
pub(crate) fn optional_not_null<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

/// Deserializes a required field that may hold JSON `null`.
///
/// Without a `default`, a missing key is an error; `null` becomes `None`.
pub(crate) fn required_nullable<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer)
}

/// Whether the value has at least one character that ECMAScript `\S` matches.
///
/// ECMAScript counts U+FEFF as whitespace but not U+0085, while Rust's `char::is_whitespace`
/// treats both as whitespace, so the check handles them explicitly.
pub(crate) fn has_non_whitespace(value: &str) -> bool {
    value
        .chars()
        .any(|ch| ch == '\u{0085}' || (!ch.is_whitespace() && ch != '\u{feff}'))
}

/// Deserializes a string and requires at least one non-whitespace character.
pub(crate) fn non_whitespace_string<'de, D>(deserializer: D) -> Result<String, D::Error>
where
    D: Deserializer<'de>,
{
    let value = String::deserialize(deserializer)?;
    if has_non_whitespace(&value) {
        Ok(value)
    } else {
        Err(de::Error::custom(
            "string must contain a non-whitespace character",
        ))
    }
}

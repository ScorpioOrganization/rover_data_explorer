//! Who makes a request. v1 is single user on localhost (decision 0009), so it is always `local`;
//! a shared server (later) fills it from its login.

use std::convert::Infallible;

use axum::extract::FromRequestParts;
use axum::http::request::Parts;

/// The user of a request; every handler takes one.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Principal {
    pub id: String,
}

impl<S: Send + Sync> FromRequestParts<S> for Principal {
    type Rejection = Infallible;

    async fn from_request_parts(_parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        Ok(Principal {
            id: "local".to_owned(),
        })
    }
}

//! Signed messages between this computer, Editmamei Connect and the relay: compact JWS, ES256 and nothing else, with
//! the kind of message in the header so one can never pass as another.

use aws_lc_rs::rand::SystemRandom;
use aws_lc_rs::signature::{
    ECDSA_P256_SHA256_FIXED, ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair,
    UnparsedPublicKey,
};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::PathBuf;

pub const ENROLL: &str = "emc-enroll+jwt";
pub const CONNECT: &str = "emc-connect+jwt";
pub const LEAVE: &str = "emc-leave+jwt";
/// One request for a photo of the account (`photos`).
pub const PHOTO: &str = "emc-photo+jwt";
pub const GRANT: &str = "emc-grant+jwt";

/// How far this computer's clock may be from Connect's.
const SKEW_S: i64 = 90;
/// The longest a grant may say it lives.
const GRANT_LIFE_S: i64 = 60;
/// The largest grant the relay carries.
const MAX_GRANT: usize = 256 * 1024;

/// A public P-256 key as Connect and the relay exchange it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Jwk {
    pub kty: String,
    pub crv: String,
    pub x: String,
    pub y: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kid: Option<String>,
}

impl Jwk {
    /// The point as the crypto library takes it, or None for anything but a P-256 key.
    fn point(&self) -> Option<Vec<u8>> {
        if self.kty != "EC" || self.crv != "P-256" {
            return None;
        }
        let (x, y) = (B64.decode(&self.x).ok()?, B64.decode(&self.y).ok()?);
        if x.len() != 32 || y.len() != 32 {
            return None;
        }
        Some([&[4u8][..], &x, &y].concat())
    }
}

pub fn random_id() -> Result<String, String> {
    let mut b = [0u8; 18];
    getrandom::fill(&mut b).map_err(|_| "The system could not make a random value.".to_string())?;
    Ok(B64.encode(b))
}

/// This computer's own key. The private half never leaves it: it is kept in the system keychain. No `Debug`.
pub struct DeviceKey {
    pair: EcdsaKeyPair,
    pkcs8: Vec<u8>,
}

impl DeviceKey {
    pub fn generate() -> Result<Self, String> {
        let doc =
            EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &SystemRandom::new())
                .map_err(|_| "A key for this computer could not be made.".to_string())?;
        Self::from_pkcs8(doc.as_ref())
    }

    fn from_pkcs8(bytes: &[u8]) -> Result<Self, String> {
        let pair = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, bytes)
            .map_err(|_| "This computer's saved key could not be read.".to_string())?;
        Ok(Self {
            pair,
            pkcs8: bytes.to_vec(),
        })
    }

    pub fn to_text(&self) -> String {
        B64.encode(&self.pkcs8)
    }

    pub fn from_text(text: &str) -> Result<Self, String> {
        let bytes = B64
            .decode(text)
            .map_err(|_| "This computer's saved key could not be read.".to_string())?;
        Self::from_pkcs8(&bytes)
    }

    pub fn jwk(&self) -> Jwk {
        let p = self.pair.public_key().as_ref();
        Jwk {
            kty: "EC".into(),
            crv: "P-256".into(),
            x: B64.encode(&p[1..33]),
            y: B64.encode(&p[33..65]),
            kid: None,
        }
    }

    /// One message of `typ` for `aud`, good for a minute from `now`, used once. `extra` adds its own claims.
    pub fn sign(&self, typ: &str, aud: &str, extra: Value, now: u64) -> Result<String, String> {
        let mut claims = json!({ "aud": aud, "iat": now, "exp": now + 60, "jti": random_id()? });
        if let (Some(c), Value::Object(e)) = (claims.as_object_mut(), extra) {
            c.extend(e);
        }
        let head = B64.encode(json!({ "alg": "ES256", "typ": typ }).to_string());
        let input = format!("{head}.{}", B64.encode(claims.to_string()));
        let sig = self
            .pair
            .sign(&SystemRandom::new(), input.as_bytes())
            .map_err(|_| "This computer could not sign the request.".to_string())?;
        Ok(format!("{input}.{}", B64.encode(sig.as_ref())))
    }
}

/// One call Connect has signed for this computer.
#[derive(Debug, PartialEq)]
pub struct Grant {
    pub app: String,
    pub verb: String,
    pub args: serde_json::Map<String, Value>,
    pub ms: u64,
}

/// Grants already used, until they could no longer be used again anyway.
#[derive(Default)]
pub struct Used {
    until: HashMap<String, i64>,
    file: Option<PathBuf>,
}

impl Used {
    /// Keeps them in this file too, so that starting the app again does not make one good again. Read once.
    pub fn keep_in(&mut self, file: PathBuf) {
        if self.file.is_some() {
            return;
        }
        let kept: HashMap<String, i64> = std::fs::read(&file)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        self.until.extend(kept);
        self.file = Some(file);
    }

    fn take(&mut self, id: &str, until: i64, now: i64) -> bool {
        self.until.retain(|_, t| *t >= now);
        let new = self.until.insert(id.to_string(), until).is_none();
        if let Some(file) = self.file.as_ref().filter(|_| new) {
            // A disk that takes nothing does not stop the work: until the app ends, they are known here.
            let _ = super::activity::write_own(file, &self.until);
        }
        new
    }
}

/// Checks a grant: signed by one of Connect's `keys`, by `issuer`, for this `device` and this call `id`, fresh, and not
/// used before. A grant that fails in any way is None; which way is nobody's business but the log's.
pub fn check_grant(
    token: &str,
    keys: &[Jwk],
    issuer: &str,
    device: &str,
    id: &str,
    used: &mut Used,
    now: u64,
) -> Option<Grant> {
    if token.len() > MAX_GRANT {
        return None;
    }
    let mut parts = token.split('.');
    let (h, c, s, None) = (parts.next()?, parts.next()?, parts.next()?, parts.next()) else {
        return None;
    };
    let header: Value = serde_json::from_slice(&B64.decode(h).ok()?).ok()?;
    if header["alg"] != "ES256" || header["typ"] != GRANT || header.get("crit").is_some() {
        return None;
    }
    let kid = header["kid"].as_str()?;
    let point = keys
        .iter()
        .find(|k| k.kid.as_deref() == Some(kid))?
        .point()?;
    let sig = B64.decode(s).ok()?;
    UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, &point)
        .verify(&token.as_bytes()[..h.len() + 1 + c.len()], &sig)
        .ok()?;

    let claims: Value = serde_json::from_slice(&B64.decode(c).ok()?).ok()?;
    let text = |k: &str| claims[k].as_str();
    if text("iss")? != issuer || text("aud")? != device || text("jti")? != id {
        return None;
    }
    let (iat, exp, now) = (claims["iat"].as_i64()?, claims["exp"].as_i64()?, now as i64);
    if exp <= iat || exp - iat > GRANT_LIFE_S || iat > now + SKEW_S || exp < now - SKEW_S {
        return None;
    }
    let grant = Grant {
        app: text("app")?
            .chars()
            .filter(|c| !c.is_control())
            .take(60)
            .collect(),
        verb: text("verb")?.to_string(),
        args: claims["args"].as_object()?.clone(),
        ms: claims["ms"].as_u64()?.clamp(1_000, 180_000),
    };
    // Last, so that only a good grant is remembered.
    used.take(id, exp + SKEW_S, now).then_some(grant)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "call-0123456789abcdef";
    const NOW: u64 = 1_800_000_000;

    fn grant_with(key: &DeviceKey, typ: &str, change: Value) -> String {
        let mut claims = json!({ "iss": "https://c.invalid", "aud": "dev_a", "jti": ID, "iat": NOW, "exp": NOW + 60, "app": "Chat", "verb": "preview", "args": {"max_px": 800}, "ms": 5000 });
        claims
            .as_object_mut()
            .unwrap()
            .extend(change.as_object().unwrap().clone());
        let head = B64.encode(json!({ "alg": "ES256", "typ": typ, "kid": "k1" }).to_string());
        let input = format!("{head}.{}", B64.encode(claims.to_string()));
        let sig = key
            .pair
            .sign(&SystemRandom::new(), input.as_bytes())
            .unwrap();
        format!("{input}.{}", B64.encode(sig.as_ref()))
    }

    fn keys(key: &DeviceKey) -> Vec<Jwk> {
        vec![Jwk {
            kid: Some("k1".into()),
            ..key.jwk()
        }]
    }

    fn check(token: &str, k: &[Jwk], used: &mut Used, now: u64) -> Option<Grant> {
        check_grant(token, k, "https://c.invalid", "dev_a", ID, used, now)
    }

    #[test]
    fn a_good_grant_works_once() {
        let key = DeviceKey::generate().unwrap();
        let (k, t) = (keys(&key), grant_with(&key, GRANT, json!({})));
        let mut used = Used::default();
        let g = check(&t, &k, &mut used, NOW + 5).unwrap();
        assert_eq!(
            (g.app.as_str(), g.verb.as_str(), g.ms),
            ("Chat", "preview", 5000)
        );
        assert_eq!(g.args["max_px"], 800);
        assert_eq!(check(&t, &k, &mut used, NOW + 5), None);
        // Still remembered at the last moment its time would allow it.
        assert_eq!(check(&t, &k, &mut used, NOW + 60 + 90), None);
    }

    #[test]
    fn starting_the_app_again_does_not_make_a_grant_good_again() {
        let dir =
            std::env::temp_dir().join(format!("editmamei-remote-used-{}", std::process::id()));
        let file = dir.join("remote-used.json");
        let app = || {
            let mut used = Used::default();
            used.keep_in(file.clone());
            used
        };
        let key = DeviceKey::generate().unwrap();
        let k = keys(&key);
        let t = grant_with(&key, GRANT, json!({}));
        assert!(check(&t, &k, &mut app(), NOW + 5).is_some());
        assert_eq!(check(&t, &k, &mut app(), NOW + 5), None);
        // It holds only what could still be used.
        assert!(app().take("later", 2 * NOW as i64, NOW as i64 + 1000));
        assert_eq!(app().until.len(), 1);
        // A file that cannot be read counts as empty.
        std::fs::write(&file, "{").unwrap();
        assert!(check(&t, &k, &mut app(), NOW + 5).is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_grant_that_is_not_quite_right_is_refused() {
        let key = DeviceKey::generate().unwrap();
        let other = DeviceKey::generate().unwrap();
        let k = keys(&key);
        let bad = |t: String, now: u64| check(&t, &k, &mut Used::default(), now).is_none();
        for change in [
            json!({"iss": "https://other.invalid"}),
            json!({"aud": "dev_b"}),
            json!({"jti": "call-another-one-0000"}),
            json!({"exp": NOW + 3600}),
            json!({"exp": NOW - 1}),
            json!({"args": "x"}),
            json!({"verb": null}),
        ] {
            assert!(
                bad(grant_with(&key, GRANT, change.clone()), NOW),
                "{change}"
            );
        }
        assert!(bad(grant_with(&other, GRANT, json!({})), NOW));
        assert!(bad(grant_with(&key, CONNECT, json!({})), NOW));
        assert!(bad(grant_with(&key, GRANT, json!({})), NOW + 200));
        assert!(bad(grant_with(&key, GRANT, json!({})), NOW - 200));
        let t = grant_with(&key, GRANT, json!({}));
        // The claims changed under the signature, and no signature at all.
        let p: Vec<&str> = t.split('.').collect();
        let forged = B64.encode(json!({"iss":"https://c.invalid"}).to_string());
        assert!(bad(format!("{}.{forged}.{}", p[0], p[2]), NOW));
        let none = B64.encode(json!({"alg":"none","typ":GRANT,"kid":"k1"}).to_string());
        assert!(bad(format!("{none}.{}.", p[1]), NOW));
        assert!(!bad(t, NOW));
    }

    #[test]
    fn the_key_comes_back_from_its_text() {
        let key = DeviceKey::generate().unwrap();
        assert_eq!(
            DeviceKey::from_text(&key.to_text()).unwrap().jwk(),
            key.jwk()
        );
        assert!(DeviceKey::from_text("nope").is_err());
        assert_eq!(key.jwk().point().unwrap().len(), 65);
    }
}

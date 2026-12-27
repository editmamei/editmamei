//! What the person keeps in their account, for the window to show: the list, the small pictures, and whether their plan has
//! any of it. The photos themselves come through the photo folder.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Duration;

use super::photos::{Me, NO_STORAGE, UNREACHED, refused};
use crate::connect::ConnectState;

const PATH: &str = "/desktop/photos";
const INCLUDED: &str = "/desktop/included";
const ASK: Duration = Duration::from_secs(30);
/// Photos on one page of the list.
const PAGE: usize = 48;
const MAX_PAGE: usize = 1024 * 1024;
const MAX_SMALL: usize = 256 * 1024;

#[derive(Deserialize, Serialize, Clone, PartialEq, Debug)]
#[serde(rename_all(deserialize = "camelCase"))]
pub struct Photo {
    pub id: String,
    pub name: String,
    pub bytes: u64,
    /// The photo it is an edited version of.
    pub original: Option<String>,
    /// Milliseconds since 1970.
    pub added_at: i64,
    /// It has a small picture.
    pub small: bool,
    /// The folder of its album, when it is in the photo folder on this computer.
    #[serde(skip_deserializing)]
    pub album: Option<String>,
    /// It is in the photo folder, so it can be opened here.
    #[serde(skip_deserializing)]
    pub here: bool,
}

/// One page, newest first.
#[derive(Deserialize, Serialize, Clone, PartialEq, Debug)]
pub struct Page {
    /// Their plan has storage, or there are photos in it.
    pub storage: bool,
    pub photos: Vec<Photo>,
    pub next: Option<String>,
}

/// What the person's plan has.
#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Debug, Default)]
pub struct Included {
    pub computer: bool,
    pub storage: bool,
}

async fn body(mut res: reqwest::Response, max: usize) -> Option<Vec<u8>> {
    let mut all = Vec::new();
    while let Some(b) = res.chunk().await.ok()? {
        all.extend_from_slice(&b);
        if all.len() > max {
            return None;
        }
    }
    Some(all)
}

/// Letters, digits and a few signs: the only thing of the window's that is ever put into an address.
fn is_cursor(c: &str) -> bool {
    let plain = |b: u8| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~');
    !c.is_empty() && c.len() <= 200 && c.bytes().all(plain)
}

fn is_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

async fn get(me: &Me<'_>, path: &str, query: &str, max: usize) -> Result<Vec<u8>, String> {
    let res = me
        .ask_at(reqwest::Method::GET, path, query)?
        .timeout(ASK)
        .send()
        .await
        .map_err(|_| UNREACHED.to_string())?;
    match res.status().as_u16() {
        200 => body(res, max).await.ok_or_else(|| UNREACHED.into()),
        403 => Err(NO_STORAGE.into()),
        s => Err(refused(s)),
    }
}

pub async fn page(me: &Me<'_>, after: Option<&str>) -> Result<Page, String> {
    let query = match after {
        None => format!("?limit={PAGE}"),
        Some(c) if is_cursor(c) => format!("?limit={PAGE}&cursor={c}"),
        Some(_) => return Err("There is no such page.".into()),
    };
    let bytes = get(me, PATH, &query, MAX_PAGE).await?;
    let mut page: Page = serde_json::from_slice(&bytes)
        .map_err(|_| "Editmamei Connect did not answer as expected.")?;
    page.photos.retain(|p| is_id(&p.id));
    Ok(page)
}

/// The small picture of a photo, as an address the window can draw.
pub async fn small(me: &Me<'_>, id: &str) -> Result<String, String> {
    const NONE: &str = "That photo has no small picture.";
    if !is_id(id) {
        return Err(NONE.into());
    }
    let jpeg = get(me, &format!("{PATH}/{id}/small"), "", MAX_SMALL).await?;
    if !jpeg.starts_with(&[0xff, 0xd8, 0xff]) {
        return Err(NONE.into());
    }
    Ok(format!("data:image/jpeg;base64,{}", STANDARD.encode(jpeg)))
}

/// Asked with the person's sign-in to the app itself, since a computer that is in no account has nothing to sign with. None
/// when it could not be asked.
pub async fn included(account: &ConnectState) -> Option<Included> {
    if !account.status().linked {
        return Some(Included::default());
    }
    let mut token = account.access_token().await.ok()?;
    for again in [false, true] {
        let ask = account.request(reqwest::Method::GET, INCLUDED);
        let res = ask.bearer_auth(&token).timeout(ASK).send().await.ok()?;
        match res.status().as_u16() {
            200 => {
                let said: Value = serde_json::from_slice(&body(res, MAX_SMALL).await?).ok()?;
                return serde_json::from_value(said).ok();
            }
            401 if !again => token = account.refresh(Some(&token)).await.ok()?,
            // A server that has nothing of this.
            404 => return Some(Included::default()),
            _ => return None,
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::super::photos::tests::{account, answer, claims};
    use super::*;
    use crate::connect::tests::{fake, linked, unlinked};
    use serde_json::json;

    const ID: &str = "0123456789abcdef0123456789abcdef";

    fn said(v: &Value) -> Vec<u8> {
        let b = v.to_string();
        answer(200, "", b.len(), b.as_bytes())
    }

    fn photo(id: &str) -> Value {
        json!({ "id": id, "name": "Beach.jpg", "bytes": 5, "format": "jpeg", "width": 4, "height": 3, "original": null, "addedAt": 7, "takenAt": null, "small": true })
    }

    #[tokio::test]
    async fn a_page_of_the_list_is_asked_for_by_this_computer() {
        let last = format!("7.{ID}");
        let one = json!({ "storage": true, "photos": [photo(ID), photo("../../x")], "next": last });
        let a = account("stored", vec![said(&one)]).await;
        let first = page(&a.me(), None).await.unwrap();
        // Only what has an id of storage is ever asked for again.
        assert_eq!(first.photos.len(), 1);
        assert_eq!((first.photos[0].added_at, first.photos[0].here), (7, false));
        page(&a.me(), first.next.as_deref()).await.unwrap();
        let seen = a.seen.lock().unwrap();
        assert_eq!(seen[0].first, "GET /desktop/photos?limit=48 HTTP/1.1");
        assert!(seen[1].first.contains(&format!("limit=48&cursor={last} ")));
        // What is signed is the address without the question.
        assert_eq!(claims(&seen[1].proof)["htu"], "/desktop/photos");
    }

    #[tokio::test]
    async fn the_window_puts_nothing_else_into_an_address() {
        let a = account("stored-no", vec![answer(200, "", 0, b"")]).await;
        for bad in ["", "a&limit=9", "a b", "a/../b", "a#b", &"a".repeat(201)] {
            assert!(page(&a.me(), Some(bad)).await.is_err(), "{bad}");
        }
        for bad in ["", "../folder", &ID[..16], &ID.to_uppercase()] {
            assert!(small(&a.me(), bad).await.is_err(), "{bad}");
        }
        assert!(a.seen.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_small_picture_is_a_jpeg_of_a_sensible_size() {
        let jpeg = b"\xff\xd8\xff\xe0 small";
        let huge = vec![0xff; MAX_SMALL + 1];
        let answers = vec![
            answer(200, "", jpeg.len(), jpeg),
            answer(200, "", 5, b"<svg>"),
            answer(200, "", huge.len(), &huge),
            answer(404, "", 0, b""),
            answer(403, "", 0, b""),
        ];
        let a = account("stored-small", answers).await;
        let url = small(&a.me(), ID).await.unwrap();
        assert!(url.starts_with("data:image/jpeg;base64,/9j/"));
        for _ in 0..3 {
            assert!(small(&a.me(), ID).await.is_err());
        }
        assert_eq!(small(&a.me(), ID).await, Err(NO_STORAGE.into()));
        let first = &a.seen.lock().unwrap()[0].first;
        assert_eq!(*first, format!("GET /desktop/photos/{ID}/small HTTP/1.1"));
    }

    #[tokio::test]
    async fn what_the_plan_has_is_asked_with_the_sign_in_of_the_app() {
        let nothing = Some(Included::default());
        let f = fake().await;
        assert_eq!(included(&unlinked(&f).0).await, nothing);
        let (app, _) = linked(&f).await;
        // A server that has nothing of this.
        assert_eq!(included(&app).await, nothing);
        let say = |status, v| f.state.lock().unwrap().included = Some((status, v));
        say(200, json!({ "computer": true, "storage": false }));
        let computer = Some(Included {
            computer: true,
            storage: false,
        });
        assert_eq!(included(&app).await, computer);
        // A sign-in that is refused is renewed once.
        f.state.lock().unwrap().access = "another".into();
        assert_eq!(included(&app).await, computer);
        // Not known is not a no.
        say(503, json!({}));
        assert_eq!(included(&app).await, None);
        say(200, json!({ "computer": "yes" }));
        assert_eq!(included(&app).await, None);
    }
}

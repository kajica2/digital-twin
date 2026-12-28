# Gumroad login — minting the session through the X-OAuth walk

`lib/gumroad-login.js` walks the X-OAuth flow end to end and writes the
`_gumroad_app_session` jar to `~/.gumroad-cookies.txt` (mode 600, outside the
repo). See `docs/GUMROAD.md` for what the session is used for and why no API
token is available.

```bash
node lib/gumroad-login.js                        # write ~/.gumroad-cookies.txt
node lib/gumroad-login.js --out <file>           # write somewhere else
node lib/gumroad-login.js --x-cookies <file>     # the X jar to consume
node lib/gumroad-login.js --debug <file>         # dump the authorize page
node lib/gumroad-login.js --check                # is the current jar usable?
```

## The flow

1. `GET  gumroad.com/login` → CSRF token (Inertia `data-page` props)
2. `POST gumroad.com/users/auth/twitter` → **302** to X's authorize URL.
   The `/login` session cookie must ride along or Gumroad bounces to its own
   sign-in page instead.
3. `GET  x.com/oauth/authorize…` → classify the page (below)
4. `POST x.com/oauth/authorize` with the **authorize form's** CSRF token
   (skipped when the callback was already on the page)
5. `GET  gumroad.com/users/auth/twitter/callback` → sets `_gumroad_app_session`
6. `GET  gumroad.com/products` → confirms which storefront (seller id)

## The authorize page is classified, not pattern-matched

`readAuthorizePage(html)` returns one of four states, and the reason when it
cannot tell:

| state | what the page carries | what the flow does |
|---|---|---|
| `redirect` | the Gumroad callback URL | skip the accept POST; go straight to the callback |
| `authorize` | a consent form with `oauth_token` + `authenticity_token` | POST that form's token to its own action |
| `login-wall` | X's `/i/flow/login` form | the X session really is signed out — re-run `lib/x-cookie-capture.js` |
| `unknown` | none of the above | error naming what was seen + the `--debug` flag; **not** "the session is stale" |

Two bugs this fixed, both found by the real server:

- **The sign-out form's token.** X's authorize page also carries a logout
  form. Reading the first `authenticity_token` on the page posted a logout as
  the accept, and X answered 302 with no callback. The token is now read from
  *inside* the form that has a hidden `oauth_token` input.
- **Already authorized = no form.** An app the account approved before gets
  the callback on the page (meta refresh + "click here"), with no consent form
  at all. The flow used to post anyway; it now walks the callback directly.
  The callback may arrive in the body **or** in a `Location` header — both
  are accepted.

## The accept endpoint

`authorizeEndpoint()` derives `/oauth/authorize` from the authorize URL's own
origin rather than hardcoding `x.com` (Gumroad's OmniAuth strategy has used
`api.twitter.com` / `twitter.com` before). The authorize form's `action`
wins when it names one.

An **OAuth2 (PKCE)** authorize URL (`/i/oauth2/authorize`) is refused by name:
this module implements the OAuth1 handshake, and guessing at an OAuth2 accept
would post credentials to the wrong endpoint.

## The tests

`lib/gumroad-login.test.js` — **23 checks**, no network, no account, no real
jar. The pure classifier (`redirect` / `authorize` / `login-wall` / `unknown`),
the endpoint derivation, and the **whole six-request flow** against an
in-memory fetch mock: the happy path, the sign-out-token decoy, the
already-authorized page (asserts no POST happens), the callback in a 302
`Location`, the login wall, the OAuth2 refusal, the Gumroad bounce, the
missing/muted X jar, a callback that sets no session cookie, and the form
action winning over the origin endpoint. Wired into `npm run test:all` as
`test:gumroad-login`.

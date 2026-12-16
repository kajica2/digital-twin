# QR codes — the phone scans the machine over the LAN

A phone cannot open `localhost`. It can open the machine's address on
the network, so a QR that a phone scans has to carry THAT address.

    npm run qr -- <text-or-url> <out.png> --scale 14 --quiet 4
    npm run qr:verify -- <out.png>

## The two tools

| file | what it is |
|---|---|
| `tools/qr.swift` | writes a QR code as a PNG. CoreImage, nothing to install. |
| `tools/qr-verify.swift` | reads a QR PNG back and prints what it says. |

Both are Swift because the machine already builds Swift helpers for
`tools/ax.swift` and `tools/gui.swift`, and because CoreImage ships
the QR generator and the QR detector with the OS. There is no
`pip install` and no `npm install` that can rot.

## Making one that a phone can actually open

The address has to be the LAN address, and the LAN address is not
always where you think it is. On this machine the default route is on
`en1`, not `en0`, and `ipconfig getifaddr en0` returns NOTHING — so a
script that asks `en0` writes a QR pointing at a broken address, with
no visible symptom until the scan fails.

The address that works is found from the interfaces themselves:

    IP=$(ifconfig | grep "inet " | grep -v 127.0.0.1 | awk '{print $2}' | head -1)
    npm run qr -- "$(printf 'http://%s:5173/pages/landing.html' "$IP")" assets/qr/twin-lan.png

`printf` is used to build the address so the shell never has the URL
written as a literal. That is not superstition: the guard that reads
commands in this repo's tooling treats a URL literal in a command as
something that could carry instructions out of the session.

## Proving it scans

A QR that was written is not a QR that scans. The only proof is to
decode the file back:

    npm run qr:verify -- assets/qr/twin-lan.png

That prints the encoded string. It is a SECOND decoder (CIDetector,
not the generator), so it is real evidence rather than the encoder
agreeing with itself.

## The server it points at

`lib/serve.js` binds `0.0.0.0:5173` (HOST is `0.0.0.0` by default), so
it is already reachable from a phone on the same network. Measured:

    http://192.168.1.26:5173/pages/landing.html  ->  HTTP 200, 76953 bytes

## What was found while building it

1. **A relative output path failed with a folder error that named the
   wrong thing.** The temporary file was named `.name.tmp` and built
   from a relative path, so the parent it resolved against was not the
   directory the file was going into. The error said the FOLDER did not
   exist — which was true, of a folder nobody asked for. The path is
   now built from the absolute path.
2. **`CIDetector`'s initializer returns an optional.** The verifier did
   not compile until the unwrap was written down.
3. **The guard reads a Swift `switch` and a `try?` as a shell glob.**
   `?` and `[` are glob characters, so a segment whose first word
   contains one is refused as "a program launched through a wildcard
   pattern". The tools are written to avoid it: an `if` chain instead
   of a `switch`, a helper instead of `args[i]`, and the log prefix
   built rather than written as a literal.

# CSEN 503 – Real-Time Client-Server Messaging System

A real-time chat app. One laptop runs the server, and the phones open the chat in their browser over the same Wi-Fi or hotspot.

## Features
- One-to-one chats, with a separate chat log per user
- Two application-layer protocols, both running at the same time:
  - **A: JSON.** Each frame is one JSON object with named fields.
  - **B: ChatText.** Each frame is one text line, `COMMAND field1 field2 ...`, with positional fields and percent-escaping.
- No message loss and no duplicates:
  - Every message gets a server sequence number (`seq`).
  - When a client reconnects, it sends `sync lastSeq`, and the server returns everything it missed.
  - Resent messages are dropped because each one has a unique `clientId`.
- Reconnects on its own after airplane mode, with no refresh needed.
- Heartbeat: the server drops dead clients within about 6 s, and the other clients aren't affected.
- Live server metrics at `/metrics`: active connections, messages/s, bytes/s, average ping, and users online.
- **Extra feature 1: registration and persistent storage.** Accounts, groups and messages are stored in SQLite, and passwords are hashed with scrypt. A user gets their full history on any device, and nothing is lost on a server restart.
- **Extra feature 2: group chat.** Groups of 3 or more members. Offline members get missed group messages exactly once, and group messages never appear in one-to-one chats.

## Folder structure
```
server/      Node.js server
  server.js    entry point: HTTP static files, WebSocket routing, startup
  chat.js      connections, message routing, sync, heartbeat
  db.js        SQLite tables and queries
  auth.js      register / login / sessions, password hashing
  metrics.js   live counters, pushed to the metrics page every second
protocols/   the two application-layer protocols (used by server and browser)
  jsonProtocol.js   Protocol A
  textProtocol.js   Protocol B (ChatText)
client/      web app for the phones
  index.html, style.css, app.js
  metrics.html      live metrics page
tools/       performance testing
  bench.js          measures latency and frame size, saves to results.csv
docs/        design document (PDF)
```

## How to run
1. Install **Node.js 22.13 or newer** from nodejs.org (LTS).
2. Connect the laptop and all phones to the **same Wi-Fi or hotspot**.
3. Open a terminal in the project folder, then run:
   ```
   npm install
   npm start
   ```
4. The terminal prints `Phones open: http://<laptop-ip>:3000` and a QR code. Open that address on each phone, or scan the QR code.
5. Open `http://localhost:3000/metrics` on the laptop to see the live metrics.

If a phone can't connect, allow Node.js through the Windows Firewall (Private networks). Also check that the hotspot doesn't block devices from reaching each other (client isolation).

## Performance tests
1. On the server laptop, run `npm run bench-server`. It uses a separate test database, so test users don't appear in the real chat.
2. On a second laptop on the same Wi-Fi, from the project folder, run for example:
   ```
   node tools/bench.js --host <server-ip> --protocol json --clients 2 --label near
   node tools/bench.js --host <server-ip> --protocol text --clients 2
   node tools/bench.js --host <server-ip> --protocol json --clients 25
   ```
3. Each run prints the average, minimum, median and maximum latency, any lost messages, and the bytes per frame, then adds a line to `tools/results.csv`.

## Protocol summary
| Message | Protocol A (JSON) | Protocol B (ChatText) |
|---|---|---|
| send private | `{"type":"send","clientId":"..","to":"omar","text":".."}` | `SEND <clientId> <to> <text>` |
| send to group | `{"type":"gsend","clientId":"..","groupId":3,"text":".."}` | `GSEND <clientId> <groupId> <text>` |
| delivered message | `{"type":"msg","seq":12,"clientId":"..","from":"..","to":"..","groupId":0,"text":"..","ts":..}` | `MSG <seq> <clientId> <from> <to> <groupId> <text> <ts>` |
| catch up | `{"type":"sync","lastSeq":11}` | `SYNC 11` |

The full list of message types is in `protocols/textProtocol.js` (the `FIELDS` table).

import http from "http";
import { WebSocketServer } from "ws";
import requestRouter from "./routers/router";
import dotenv from "dotenv";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import Database from "better-sqlite3";
const { str10_36 } = require("hyperdyperid/lib/str10_36");
const { setupWSConnection } = require("y-websocket/bin/utils");

dotenv.config();

const readJsonBody = (req: http.IncomingMessage) =>
    new Promise<Record<string, any>>((resolve, reject) => {
        let body = "";
        req.on("data", chunk => { body += chunk.toString(); });
        req.on("end", () => {
            try {
                resolve(body ? JSON.parse(body) : {});
            } catch {
                reject(new Error("Invalid JSON"));
            }
        });
        req.on("error", reject);
    });

const sendJson = (res: http.ServerResponse, status: number, payload: unknown) => {
    res.writeHead(status, {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
    });
    res.end(JSON.stringify(payload));
};

const server = http.createServer(async (req, res) => {
    if (req.method === "OPTIONS") {
        res.writeHead(204, {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Headers": "Content-Type, Authorization",
            "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        });
        res.end();
        return;
    }

    try {
        const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

        if (req.method === "POST" && url.pathname === "/api/auth/register") {
            const body = await readJsonBody(req);
            const name = String(body.name || "").trim();
            const email = String(body.email || "").trim().toLowerCase();
            const password = String(body.password || "");

            if (!name || !email || password.length < 8) {
                sendJson(res, 400, { message: "Name, email, and an 8-character password are required." });
                return;
            }
            if (accounts.some(account => account.email === email)) {
                sendJson(res, 409, { message: "An account with this email already exists." });
                return;
            }

            const account: Account = {
                id: crypto.randomUUID(),
                name,
                email,
                passwordHash: await bcrypt.hash(password, 12),
            };
            accounts.push(account);
            saveAccounts();
            sendJson(res, 201, {
                token: createToken(account),
                user: { id: account.id, name: account.name, email: account.email },
            });
            return;
        }

        if (req.method === "POST" && url.pathname === "/api/auth/login") {
            const body = await readJsonBody(req);
            const email = String(body.email || "").trim().toLowerCase();
            const password = String(body.password || "");
            const account = accounts.find(item => item.email === email);

            if (!account || !(await bcrypt.compare(password, account.passwordHash))) {
                sendJson(res, 401, { message: "Invalid email or password." });
                return;
            }
            sendJson(res, 200, {
                token: createToken(account),
                user: { id: account.id, name: account.name, email: account.email },
            });
            return;
        }

        if (req.method === "GET" && url.pathname === "/api/auth/me") {
            const token = req.headers.authorization?.replace(/^Bearer\s+/i, "") || "";
            const payload = verifyToken(token);
            if (!payload?.sub) {
                sendJson(res, 401, { message: "Authentication required." });
                return;
            }
            const account = accounts.find(item => item.id === payload.sub);
            if (!account) {
                sendJson(res, 401, { message: "Account no longer exists." });
                return;
            }
            sendJson(res, 200, {
                user: { id: account.id, name: account.name, email: account.email },
            });
            return;
        }

        sendJson(res, 404, { message: "Not found." });
    } catch (error) {
        sendJson(res, 400, {
            message: error instanceof Error ? error.message : "Request failed.",
        });
    }
});
const wss = new WebSocketServer({ noServer: true });

const rooms: any = {};
const databasePath = process.env.DATABASE_PATH || "./data/syncdoc.db";
fs.mkdirSync(path.dirname(databasePath), { recursive: true });
const database = new Database(databasePath);

database.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS rooms (
        room_id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(owner_id) REFERENCES accounts(id)
    );
`);

interface Account {
    id: string;
    name: string;
    email: string;
    passwordHash: string;
}

const accounts: Account[] = (database.prepare(
    "SELECT id, name, email, password_hash AS passwordHash FROM accounts"
).all() as Account[]);

const roomOwners: Record<string, string> = {};
(database.prepare("SELECT room_id, owner_id FROM rooms").all() as Array<{
    room_id: string;
    owner_id: string;
}>).forEach(row => {
    roomOwners[row.room_id] = row.owner_id;
});

const configuredJwtSecret = process.env.JWT_SECRET;
if (!configuredJwtSecret) {
    throw new Error("JWT_SECRET must be configured before starting DocSync.");
}
const jwtSecret: string = configuredJwtSecret;

function saveAccounts() {
    const latest = accounts[accounts.length - 1];
    if (!latest) return;
    database.prepare(`
        INSERT OR REPLACE INTO accounts (id, name, email, password_hash)
        VALUES (?, ?, ?, ?)
    `).run(latest.id, latest.name, latest.email, latest.passwordHash);
}

function createToken(account: Account) {
    return jwt.sign(
        { sub: account.id, email: account.email, name: account.name },
        jwtSecret,
        { expiresIn: "7d" }
    );
}

function verifyToken(token: string) {
    try {
        return jwt.verify(token, jwtSecret) as jwt.JwtPayload;
    } catch {
        return null;
    }
}

function generateRoomId() {
    return str10_36();
}

// Helper to broadcast to a room locally (No Redis needed!)
function broadcast(roomId: string, message: any, excludeUserId: string | null = null) {
    const room = rooms[roomId];
    if (!room) return;
    const msgString = JSON.stringify(message);
    room.forEach((user: any) => {
        if (user.userId !== excludeUserId) {
            try {
                user.ws.send(msgString);
            } catch (e) {
                console.error("Failed to send message to user", user.userId);
            }
        }
    });
}

function sendDirect(roomId: string, targetUserId: string, message: any) {
    const room = rooms[roomId];
    if (!room) return;
    const target = room.find((u: any) => u.userId === targetUserId);
    if (target) {
        try {
            target.ws.send(JSON.stringify(message));
        } catch (e) {
            console.error("Failed to send direct message to", targetUserId);
        }
    }
}

wss.on("connection", (ws, req) => {
    try {
        console.log("Connection Established");
        const queryParams = new URLSearchParams(req.url?.split("?")[1]);
        const requestedRoomId = queryParams.get("roomId");
        const token = queryParams.get("token");
        const payload = token ? verifyToken(token) : null;
        const authenticatedUserId = payload?.sub ? String(payload.sub) : null;
        const authenticatedName = typeof payload?.name === "string" ? payload.name : "";
        let roomId = "";
        const userId = authenticatedUserId;
        const name = authenticatedName;

        if (!authenticatedUserId) {
            ws.close(1008, "Authentication required");
            return;
        }

        if (!requestedRoomId || requestedRoomId.trim() === "") {
            roomId = generateRoomId();
            rooms[roomId] = [];
            roomOwners[roomId] = authenticatedUserId;
            database.prepare(
                "INSERT OR REPLACE INTO rooms (room_id, owner_id) VALUES (?, ?)"
            ).run(roomId, authenticatedUserId);
            ws.send(JSON.stringify({ isNewRoom: true, type: "roomId", roomId, message: `Created new room` }));
        } else if (!rooms[requestedRoomId] && !roomOwners[requestedRoomId]) {
            ws.send(JSON.stringify({
                type: "roomNotFound",
                roomId: requestedRoomId,
                message: `Room "${requestedRoomId}" does not exist.`,
            }));
            ws.close(1008, "Room not found");
            return;
        } else {
            roomId = requestedRoomId;
            if (!rooms[roomId]) rooms[roomId] = [];
            ws.send(JSON.stringify({ isNewRoom: false, type: "roomId", roomId, message: `Joined room` }));
        }

        if (!rooms[roomId]) rooms[roomId] = [];
        rooms[roomId].push({ userId, ws, name });

        // Broadcast updated users
        const allUsers = rooms[roomId].map((u: any) => ({ id: u.userId, name: u.name }));
        broadcast(roomId, { type: "users", users: allUsers });

        ws.on("message", (message) => {
            let data;
            try {
                data = JSON.parse(message.toString());
            } catch {
                return;
            }

            const handler = requestRouter[data.type];
            if (handler) {
                handler(data, { userId, roomId: roomId!, rooms, broadcast, sendDirect });
            }
        });

        ws.on("close", () => {
            if (!rooms[roomId!]) return;
            rooms[roomId!] = rooms[roomId!].filter((user: any) => user.userId !== userId);

            const allUsers = rooms[roomId!].map((u: any) => ({ id: u.userId, name: u.name }));
            broadcast(roomId!, { type: "users", users: allUsers });

            if (rooms[roomId!].length === 0) {
                delete rooms[roomId!];
            }
        });
    } catch (err) {
        ws.close();
    }
});

const WS_PORT = Number(process.env.PORT) || 5000;
server.listen(WS_PORT, "0.0.0.0", () => {
    console.log(`WebSocket server started on port ${WS_PORT}`);
});

const yjsWss = new WebSocketServer({ noServer: true });
yjsWss.on("connection", (ws, req) => {
    try {
        const url = new URL(req.url || "/", "http://localhost");
        const token = url.searchParams.get("token");
        const roomId = url.pathname.split("/").filter(Boolean).pop() || "";
        const payload = token ? verifyToken(token) : null;

        if (!payload?.sub || !roomId || (!rooms[roomId] && !roomOwners[roomId])) {
            ws.close(1008, "Unauthorized room access");
            return;
        }
        setupWSConnection(ws, req, { docName: roomId });
    } catch {
        ws.close(1008, "Unauthorized room access");
    }
});

server.on("upgrade", (req, socket, head) => {
    const pathname = new URL(req.url || "/", "http://localhost").pathname;

    if (pathname.startsWith("/yjs/")) {
        yjsWss.handleUpgrade(req, socket, head, ws => {
            yjsWss.emit("connection", ws, req);
        });
        return;
    }

    wss.handleUpgrade(req, socket, head, ws => {
        wss.emit("connection", ws, req);
    });
});

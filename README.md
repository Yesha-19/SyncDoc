# DocSync

DocSync is a real-time collaborative document workspace for creating documents, sharing rooms, formatting content, adding tables, chatting, and downloading documents.

## Features

- Real-time collaborative document editing with Yjs
- Live room presence
- Email/password account authentication
- JWT-protected room and Yjs connections
- Room ownership and authorized room joining
- SQLite account and room metadata storage
- Group chat with image attachment support
- Editable document title
- Copy room link or room code
- Rich-text formatting:
  - Bold
  - Underline
  - Text color
  - Highlight color
- Table tools:
  - Insert a table
  - Add or remove rows
  - Add or remove columns
- Downloads:
  - DOCX with document text and tables
  - PDF with document text and tables
- Responsive dark interface

## Project Structure

- `apps/frontend` - React, TypeScript, Vite, Tailwind CSS, Recoil
- `apps/websocket-server` - WebSocket server and Yjs synchronization server

## Technology

- React 18
- TypeScript
- Vite
- Tailwind CSS
- Yjs and `y-websocket`
- WebSockets
- Radix UI
- `docx`
- `jspdf`

## Prerequisites

- Node.js 18 or newer
- npm 10 or newer

## Installation

```bash
git clone https://github.com/Yesha-19/SyncDoc.git
cd SyncDoc
npm install
```

## Environment Variables

Create `apps/frontend/.env.local`:

```env
VITE_API_SERVER_URL=http://localhost:5000
VITE_WEBSOCKET_SERVER_URL=ws://localhost:5000
VITE_YJS_SERVER_URL=ws://localhost:5000/yjs
```

Create `apps/websocket-server/.env`:

```env
PORT=5000
JWT_SECRET=use-a-long-random-secret-generated-separately-for-production
```

## Run Locally

Start the backend:

```bash
cd apps/websocket-server
npm run dev
```

Start the frontend in another terminal:

```bash
cd apps/frontend
npm run dev
```

Open `http://localhost:5173`, enter a name, and create or join a room.

## Available Scripts

Run from the repository root:

```bash
npm run dev
npm run build
npm run lint
npm run format
```

## Downloads

Open the **Download** menu in the document editor header:

- **Download as DOCX** exports the title, formatted text, and tables.
- **Download as PDF** exports the title and document content, including tables.

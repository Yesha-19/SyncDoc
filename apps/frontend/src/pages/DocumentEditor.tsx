import { useEffect, useRef, useState } from "react";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import {
    Bold,
    Copy,
    Download,
    FileText,
    Highlighter,
    LogOut,
    Minus,
    Palette,
    Plus,
    Table as TableIcon,
    Underline,
    Users,
    Wifi,
    WifiOff,
} from "lucide-react";
import { useNavigate, useParams } from "react-router-dom";
import { useRecoilState } from "recoil";
import {
    BorderStyle,
    Document,
    Packer,
    Paragraph,
    Table as DocxTable,
    TableCell,
    TableRow,
    TextRun,
    WidthType,
} from "docx";
import { jsPDF } from "jspdf";
import DOMPurify from "dompurify";
import { socketAtom } from "../atoms/socketAtom";
import { userAtom } from "../atoms/userAtom";
import { connectedUsersAtom } from "../atoms/connectedUsersAtom";
import { ChatWindow, type ChatMessage } from "../components/ChatWindow";
import { UserList } from "../components/UsersList";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";

const YJS_SERVER_URL =
    import.meta.env.VITE_YJS_SERVER_URL || "ws://localhost:5000/yjs";

export const DocumentEditor = () => {
    const { roomId = "" } = useParams();
    const navigate = useNavigate();
    const [socket, setSocket] = useRecoilState<WebSocket | null>(socketAtom);
    const [user, setUser] = useRecoilState(userAtom);
    const [users, setUsers] = useRecoilState<any[]>(connectedUsersAtom);

    const [messages, setMessages] = useState<ChatMessage[]>([]);
    const [copied, setCopied] = useState(false);
    const [docTitle, setDocTitle] = useState("Untitled Document");
    const [editingTitle, setEditingTitle] = useState(false);

    // Yjs refs for document CRDT
    const ydocRef = useRef<Y.Doc | null>(null);
    const providerRef = useRef<WebsocketProvider | null>(null);
    const editorRef = useRef<HTMLDivElement>(null);
    // Track whether we're applying a remote update to avoid feedback loops
    const isRemoteUpdate = useRef(false);

    const sanitizeEditorHtml = (html: string) =>
        DOMPurify.sanitize(html, {
            USE_PROFILES: { html: true },
            ADD_TAGS: ["table", "thead", "tbody", "tfoot", "tr", "th", "td"],
            ADD_ATTR: ["style", "colspan", "rowspan"],
        });

    // ── Yjs setup ──────────────────────────────────────────────────────────────
    useEffect(() => {
        if (!roomId) return;

        const ydoc = new Y.Doc();
        const ytext = ydoc.getText("document");
        const ymeta = ydoc.getMap("meta");

        const token = user.token || localStorage.getItem("syncdoc-token") || "";
        const provider = new WebsocketProvider(
            YJS_SERVER_URL,
            roomId,
            ydoc,
            { params: { token } }
        );
        ydocRef.current = ydoc;
        providerRef.current = provider;

        // Hydrate textarea when remote state arrives
        const onSync = (isSynced: boolean) => {
            if (isSynced && editorRef.current) {
                isRemoteUpdate.current = true;
                editorRef.current.innerHTML = sanitizeEditorHtml(ytext.toString());
                isRemoteUpdate.current = false;
                const savedTitle = ymeta.get("title") as string | undefined;
                if (savedTitle) setDocTitle(savedTitle);
            }
        };
        provider.on("sync", onSync);

        // Reflect any remote text changes into the textarea
        const onTextChange = () => {
            if (editorRef.current && !isRemoteUpdate.current) {
                const remoteContent = ytext.toString();
                if (editorRef.current.innerHTML !== remoteContent) {
                    isRemoteUpdate.current = true;
                    editorRef.current.innerHTML = sanitizeEditorHtml(remoteContent);
                    isRemoteUpdate.current = false;
                }
            }
        };
        ytext.observe(onTextChange);

        // Reflect remote title changes
        const onMetaChange = () => {
            const t = ymeta.get("title") as string | undefined;
            if (t) setDocTitle(t);
        };
        ymeta.observe(onMetaChange);

        return () => {
            provider.off("sync", onSync);
            ytext.unobserve(onTextChange);
            ymeta.unobserve(onMetaChange);
            provider.destroy();
            ydoc.destroy();
        };
    }, [roomId, user.token]);

    // ── WebSocket (presence + chat) ────────────────────────────────────────────
    useEffect(() => {
        if (!socket) { navigate("/start"); return; }

        const handleMessage = (event: MessageEvent) => {
            try {
                const data = JSON.parse(event.data);
                if (data.type === "users") setUsers(data.users || []);
                if (data.type === "chat_message")
                    setMessages(prev => [
                        ...prev,
                        { ...data, id: `${data.senderId}-${data.timestamp}` },
                    ]);
            } catch { /* ignore malformed messages */ }
        };

        socket.addEventListener("message", handleMessage);
        socket.send(JSON.stringify({ type: "requestToGetUsers", roomId }));
        return () => socket.removeEventListener("message", handleMessage);
    }, [navigate, roomId, setUsers, socket]);

    // ── Handlers ───────────────────────────────────────────────────────────────
    const handleEditorInput = () => {
        if (isRemoteUpdate.current || !ydocRef.current) return;
        const ydoc = ydocRef.current;
        const ytext = ydoc.getText("document");
        const newValue = sanitizeEditorHtml(editorRef.current?.innerHTML || "");
        const oldValue = ytext.toString();

        let start = 0;
        while (
            start < oldValue.length
            && start < newValue.length
            && oldValue[start] === newValue[start]
        ) start++;

        let oldEnd = oldValue.length;
        let newEnd = newValue.length;
        while (
            oldEnd > start
            && newEnd > start
            && oldValue[oldEnd - 1] === newValue[newEnd - 1]
        ) {
            oldEnd--;
            newEnd--;
        }

        ydoc.transact(() => {
            if (oldEnd > start) ytext.delete(start, oldEnd - start);
            if (newEnd > start) ytext.insert(start, newValue.slice(start, newEnd));
        });
    };

    const handleTitleChange = (newTitle: string) => {
        setDocTitle(newTitle);
        if (ydocRef.current) {
            const ymeta = ydocRef.current.getMap("meta");
            ymeta.set("title", newTitle);
        }
    };

    const runEditorCommand = (command: string, value?: string) => {
        editorRef.current?.focus();
        document.execCommand(command, false, value);
        handleEditorInput();
    };

    const insertTable = () => {
        const rows = window.prompt("Number of rows", "3");
        const columns = window.prompt("Number of columns", "3");
        const rowCount = Math.max(1, Math.min(20, Number.parseInt(rows || "3", 10) || 3));
        const columnCount = Math.max(1, Math.min(20, Number.parseInt(columns || "3", 10) || 3));
        const body = Array.from({ length: rowCount }, () =>
            `<tr>${Array.from({ length: columnCount }, () =>
                `<td style="border:1px solid #64748b;padding:8px;min-width:80px">&nbsp;</td>`
            ).join("")}</tr>`
        ).join("");

        runEditorCommand(
            "insertHTML",
            `<table style="border-collapse:collapse;width:100%;margin:12px 0">${body}</table><p><br></p>`
        );
    };

    const getSelectedTableCell = () => {
        const selection = window.getSelection();
        if (!selection?.anchorNode) return null;
        const node = selection.anchorNode.nodeType === Node.ELEMENT_NODE
            ? selection.anchorNode as Element
            : selection.anchorNode.parentElement;
        return node?.closest("td, th") as HTMLTableCellElement | null;
    };

    const addTableRow = () => {
        const cell = getSelectedTableCell();
        if (!cell) return;
        const row = cell.parentElement as HTMLTableRowElement;
        const table = row.closest("table");
        if (!table) return;
        const newRow = row.cloneNode(true) as HTMLTableRowElement;
        Array.from(newRow.cells).forEach(tableCell => {
            tableCell.innerHTML = "&nbsp;";
        });
        row.after(newRow);
        handleEditorInput();
    };

    const removeTableRow = () => {
        const cell = getSelectedTableCell();
        const row = cell?.parentElement as HTMLTableRowElement | null;
        if (!row) return;
        const table = row.closest("table");
        if (table && table.rows.length > 1) row.remove();
        handleEditorInput();
    };

    const addTableColumn = () => {
        const cell = getSelectedTableCell();
        if (!cell) return;
        const row = cell.parentElement as HTMLTableRowElement;
        const table = row.closest("table");
        if (!table) return;
        const columnIndex = Array.from(row.cells).indexOf(cell);
        Array.from(table.rows).forEach(tableRow => {
            const newCell = document.createElement(
                tableRow === table.rows[0] ? "td" : "td"
            );
            newCell.innerHTML = "&nbsp;";
            newCell.style.border = "1px solid #64748b";
            newCell.style.padding = "8px";
            newCell.style.minWidth = "80px";
            if (tableRow.cells[columnIndex + 1]) {
                tableRow.cells[columnIndex + 1].before(newCell);
            } else {
                tableRow.appendChild(newCell);
            }
        });
        handleEditorInput();
    };

    const removeTableColumn = () => {
        const cell = getSelectedTableCell();
        if (!cell) return;
        const row = cell.parentElement as HTMLTableRowElement;
        const table = row.closest("table");
        if (!table) return;
        const columnIndex = Array.from(row.cells).indexOf(cell);
        if (columnIndex < 0) return;
        let canRemove = true;
        Array.from(table.rows).forEach(tableRow => {
            if (tableRow.cells.length <= 1) canRemove = false;
        });
        if (!canRemove) return;
        Array.from(table.rows).forEach(tableRow => tableRow.cells[columnIndex]?.remove());
        handleEditorInput();
    };

    const copyRoom = async () => {
        await navigator.clipboard.writeText(roomId);
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
    };

    const logout = () => {
        if (socket) socket.close();
        setSocket(null);
        setUser({ id: "", name: "", email: "", token: "", roomId: "" });
        localStorage.removeItem("syncdoc-token");
        localStorage.removeItem("syncdoc-user-id");
        localStorage.removeItem("syncdoc-user-name");
        localStorage.removeItem("syncdoc-user-email");
        navigate("/start");
    };

    const getDocumentContent = () =>
        ydocRef.current?.getText("document").toString()
        ?? editorRef.current?.innerHTML
        ?? "";

    const parseDocumentHtml = (html: string) =>
        new DOMParser().parseFromString(html || "<p></p>", "text/html").body;

    const htmlToDocxChildren = (html: string) => {
        const body = parseDocumentHtml(html);
        const children: Array<Paragraph | DocxTable> = [];

        body.childNodes.forEach(node => {
            if (node.nodeType === Node.TEXT_NODE) {
                const text = node.textContent?.trim();
                if (text) children.push(new Paragraph({ children: [new TextRun(text)] }));
                return;
            }

            if (!(node instanceof HTMLElement)) return;
            if (node.tagName === "TABLE") {
                const rows = Array.from(node.querySelectorAll(":scope > tbody > tr"))
                    .length
                    ? Array.from(node.querySelectorAll(":scope > tbody > tr"))
                    : Array.from(node.querySelectorAll(":scope > tr"));

                children.push(new DocxTable({
                    width: { size: 100, type: WidthType.PERCENTAGE },
                    borders: {
                        top: { style: BorderStyle.SINGLE, size: 1, color: "64748B" },
                        bottom: { style: BorderStyle.SINGLE, size: 1, color: "64748B" },
                        left: { style: BorderStyle.SINGLE, size: 1, color: "64748B" },
                        right: { style: BorderStyle.SINGLE, size: 1, color: "64748B" },
                        insideHorizontal: { style: BorderStyle.SINGLE, size: 1, color: "64748B" },
                        insideVertical: { style: BorderStyle.SINGLE, size: 1, color: "64748B" },
                    },
                    rows: rows.map(row => new TableRow({
                        children: Array.from(row.querySelectorAll(":scope > td, :scope > th"))
                            .map(cell => new TableCell({
                                children: [new Paragraph({
                                    children: [new TextRun({
                                        text: cell.textContent?.trim() || "",
                                        bold: cell.tagName === "TH",
                                    })],
                                })],
                            })),
                    })),
                }));
                return;
            }

            if (node.tagName === "BR") {
                children.push(new Paragraph({}));
                return;
            }

            const text = node.textContent?.trim();
            if (text) {
                children.push(new Paragraph({
                    children: [new TextRun({ text })],
                }));
            }
        });

        return children;
    };

    const getSafeFilename = () =>
        (docTitle.trim() || "Untitled Document")
            .replace(/[<>:"/\\|?*\x00-\x1F]/g, "-")
            .replace(/\s+/g, " ")
            .slice(0, 100);

    const downloadBlob = (blob: Blob, filename: string) => {
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
    };

    const downloadDocx = async () => {
        const document = new Document({
            sections: [{
                properties: {},
                children: [
                    new Paragraph({
                        children: [new TextRun({
                            text: docTitle,
                            bold: true,
                            size: 32,
                        })],
                        spacing: { after: 300 },
                    }),
                    ...htmlToDocxChildren(getDocumentContent()),
                ],
            }],
        });
        const blob = await Packer.toBlob(document);
        downloadBlob(blob, `${getSafeFilename()}.docx`);
    };

    const downloadPdf = () => {
        const pdf = new jsPDF();
        const pageWidth = pdf.internal.pageSize.getWidth();
        const leftMargin = 18;
        const rightMargin = 18;
        const usableWidth = pageWidth - leftMargin - rightMargin;
        const lineHeight = 7;
        let y = 20;

        pdf.setFont("helvetica", "bold");
        pdf.setFontSize(18);
        const titleLines = pdf.splitTextToSize(docTitle, usableWidth);
        pdf.text(titleLines, leftMargin, y);
        y += titleLines.length * lineHeight + 4;

        pdf.setFont("helvetica", "normal");
        pdf.setFontSize(11);

        const ensurePageSpace = (height: number) => {
            if (y + height > pdf.internal.pageSize.getHeight() - 18) {
                pdf.addPage();
                y = 20;
            }
        };

        const body = parseDocumentHtml(getDocumentContent());
        body.childNodes.forEach(node => {
            if (!(node instanceof HTMLElement)) {
                const text = node.textContent?.trim();
                if (!text) return;
                const lines = pdf.splitTextToSize(text, usableWidth);
                ensurePageSpace(lines.length * lineHeight);
                pdf.text(lines, leftMargin, y);
                y += lines.length * lineHeight + 2;
                return;
            }

            if (node.tagName === "TABLE") {
                const rows = node.querySelectorAll("tr");
                if (!rows.length) return;

                const columnCount = Math.max(
                    ...Array.from(rows).map(row => row.querySelectorAll("td, th").length)
                );
                if (!columnCount) return;

                const cellWidth = usableWidth / columnCount;
                rows.forEach(row => {
                    const cells = Array.from(row.querySelectorAll(":scope > td, :scope > th"));
                    const cellTexts = cells.map(cell =>
                        pdf.splitTextToSize(cell.textContent?.trim() || " ", cellWidth - 6)
                    );
                    const rowHeight = Math.max(
                        10,
                        ...cellTexts.map(lines => lines.length * lineHeight + 4)
                    );

                    ensurePageSpace(rowHeight);
                    cells.forEach((cell, index) => {
                        const x = leftMargin + index * cellWidth;
                        pdf.rect(x, y, cellWidth, rowHeight);
                        if (cell.tagName === "TH") pdf.setFont("helvetica", "bold");
                        pdf.text(cellTexts[index], x + 3, y + 6);
                        if (cell.tagName === "TH") pdf.setFont("helvetica", "normal");
                    });
                    y += rowHeight;
                });
                y += 4;
                return;
            }

            const text = node.textContent?.trim();
            if (!text) return;
            const lines = pdf.splitTextToSize(text, usableWidth);
            ensurePageSpace(lines.length * lineHeight);
            pdf.text(lines, leftMargin, y);
            y += lines.length * lineHeight + 2;
        });

        pdf.save(`${getSafeFilename()}.pdf`);
    };

    const sendChat = (text: string, imageUrl?: string) => {
        const timestamp = Date.now();
        
        // 1. Instantly display the message on the sender's own screen
        setMessages(prev => [
            ...prev,
            {
                id: `${user.id}-${timestamp}`,
                text,
                imageUrl,
                senderId: user.id || "",
                senderName: user.name || "You",
                timestamp,
            }
        ]);

        // 2. Send the message to the server so everyone else can see it
        if (socket?.readyState === WebSocket.OPEN) {
            socket.send(
                JSON.stringify({
                    type: "chat_message",
                    text,
                    imageUrl,
                    senderName: user.name,
                    timestamp,
                    roomId,
                })
            );
        }
    };

    // ── Render ─────────────────────────────────────────────────────────────────
    return (
        <main className="min-h-screen bg-[#080c16] p-3 text-slate-100 sm:p-5">
            {/* Header */}
            <header className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#111a2b] px-4 py-3">
                <div className="flex items-center gap-3">
                    <span className="grid h-8 w-8 place-items-center rounded-lg bg-gradient-to-br from-cyan-400 to-blue-600">
                        <FileText size={16} />
                    </span>
                    {editingTitle ? (
                        <input
                            autoFocus
                            value={docTitle}
                            onChange={e => handleTitleChange(e.target.value)}
                            onBlur={() => setEditingTitle(false)}
                            onKeyDown={e => { if (e.key === "Enter") setEditingTitle(false); }}
                            className="rounded-md border border-cyan-300/30 bg-[#0a1020] px-2 py-1 text-sm font-bold text-white outline-none focus:border-cyan-300/60"
                        />
                    ) : (
                        <button
                            onClick={() => setEditingTitle(true)}
                            className="text-sm font-bold text-white hover:text-cyan-300 transition-colors"
                            title="Click to rename"
                        >
                            {docTitle}
                        </button>
                    )}
                    <div className="flex items-center gap-1.5 text-xs text-slate-500">
                        {socket?.readyState === WebSocket.OPEN
                            ? <><Wifi size={12} className="text-emerald-400" /> Connected</>
                            : <><WifiOff size={12} className="text-rose-400" /> Disconnected</>}
                    </div>
                </div>
                <div className="flex items-center gap-2">
                    <DropdownMenu>
                        <DropdownMenuTrigger
                            className="flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-xs hover:bg-white/10 transition-colors"
                        >
                            <Download size={14} /> Download
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                            align="end"
                            className="min-w-40 border-white/10 bg-[#111a2b] text-slate-100"
                        >
                            <DropdownMenuItem
                                onSelect={() => void downloadDocx()}
                                className="cursor-pointer focus:bg-cyan-400/10 focus:text-cyan-200"
                            >
                                <FileText size={14} />
                                Download as DOCX
                            </DropdownMenuItem>
                            <DropdownMenuItem
                                onSelect={downloadPdf}
                                className="cursor-pointer focus:bg-cyan-400/10 focus:text-cyan-200"
                            >
                                <FileText size={14} />
                                Download as PDF
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                    <button
                        onClick={copyRoom}
                        className="flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-xs hover:bg-white/10 transition-colors"
                    >
                        <Copy size={14} /> {copied ? "Copied!" : "Copy room"}
                    </button>
                    <button
                        onClick={logout}
                        className="flex items-center gap-2 rounded-lg border border-rose-300/15 px-3 py-2 text-xs text-rose-200 hover:bg-rose-400/10 transition-colors"
                    >
                        <LogOut size={14} /> Logout
                    </button>
                    <span className="flex items-center gap-1 text-xs text-slate-400">
                        <Users size={14} /> {users.length}
                    </span>
                </div>
            </header>

            {/* Main layout */}
            <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_300px]">
                {/* Document editor panel */}
                <section className="min-w-0 overflow-hidden rounded-xl border border-white/10 bg-[#0d1423]">
                    {/* Toolbar */}
                    <div className="flex flex-wrap items-center gap-1 border-b border-white/10 bg-[#111a2b] px-4 py-2">
                        <button
                            type="button"
                            onMouseDown={e => e.preventDefault()}
                            onClick={() => runEditorCommand("bold")}
                            className="grid h-8 w-8 place-items-center rounded-md text-slate-300 hover:bg-white/10 hover:text-white"
                            title="Bold"
                        >
                            <Bold size={15} />
                        </button>
                        <button
                            type="button"
                            onMouseDown={e => e.preventDefault()}
                            onClick={() => runEditorCommand("underline")}
                            className="grid h-8 w-8 place-items-center rounded-md text-slate-300 hover:bg-white/10 hover:text-white"
                            title="Underline"
                        >
                            <Underline size={15} />
                        </button>
                        <label
                            className="relative grid h-8 w-8 cursor-pointer place-items-center rounded-md text-slate-300 hover:bg-white/10 hover:text-white"
                            title="Text color"
                        >
                            <Palette size={15} />
                            <input
                                type="color"
                                aria-label="Text color"
                                className="absolute inset-0 cursor-pointer opacity-0"
                                onInput={e => runEditorCommand("foreColor", e.currentTarget.value)}
                            />
                        </label>
                        <label
                            className="relative grid h-8 w-8 cursor-pointer place-items-center rounded-md text-slate-300 hover:bg-white/10 hover:text-white"
                            title="Highlight color"
                        >
                            <Highlighter size={15} />
                            <input
                                type="color"
                                defaultValue="#facc15"
                                aria-label="Highlight color"
                                className="absolute inset-0 cursor-pointer opacity-0"
                                onInput={e => runEditorCommand("hiliteColor", e.currentTarget.value)}
                            />
                        </label>
                        <span className="mx-1 h-5 w-px bg-white/10" />
                        <button
                            type="button"
                            onMouseDown={e => e.preventDefault()}
                            onClick={insertTable}
                            className="grid h-8 w-8 place-items-center rounded-md text-slate-300 hover:bg-white/10 hover:text-white"
                            title="Add table"
                        >
                            <TableIcon size={15} />
                        </button>
                        <button
                            type="button"
                            onMouseDown={e => e.preventDefault()}
                            onClick={addTableRow}
                            className="flex h-8 items-center gap-1 rounded-md px-2 text-[11px] text-slate-300 hover:bg-white/10 hover:text-white"
                            title="Add row"
                        >
                            <Plus size={14} /> Row
                        </button>
                        <button
                            type="button"
                            onMouseDown={e => e.preventDefault()}
                            onClick={removeTableRow}
                            className="flex h-8 items-center gap-1 rounded-md px-2 text-[11px] text-slate-300 hover:bg-white/10 hover:text-white"
                            title="Remove row"
                        >
                            <Minus size={14} /> Row
                        </button>
                        <button
                            type="button"
                            onMouseDown={e => e.preventDefault()}
                            onClick={addTableColumn}
                            className="flex h-8 items-center gap-1 rounded-md px-2 text-[11px] text-slate-300 hover:bg-white/10 hover:text-white"
                            title="Add column"
                        >
                            <Plus size={14} /> Col
                        </button>
                        <button
                            type="button"
                            onMouseDown={e => e.preventDefault()}
                            onClick={removeTableColumn}
                            className="flex h-8 items-center gap-1 rounded-md px-2 text-[11px] text-slate-300 hover:bg-white/10 hover:text-white"
                            title="Remove column"
                        >
                            <Minus size={14} /> Col
                        </button>
                        <span className="ml-auto text-xs text-slate-500">Shared document · changes sync in real time</span>
                        <span className="ml-auto rounded-full bg-emerald-400/10 px-2 py-0.5 text-[10px] font-bold text-emerald-300">LIVE</span>
                    </div>

                    {/* Collaborative rich-text editor */}
                    <div
                        ref={editorRef}
                        contentEditable
                        suppressContentEditableWarning
                        onInput={handleEditorInput}
                        data-placeholder="Start writing… your collaborators will see every change instantly."
                        className="syncdoc-editor h-[calc(100vh-14rem)] min-h-[480px] w-full overflow-y-auto bg-[#0d1423] px-6 py-5 text-sm leading-7 text-slate-200 outline-none"
                        spellCheck
                    />
                </section>

                {/* Right sidebar */}
                <aside className="flex min-h-[520px] flex-col gap-3">
                    {/* Presence panel */}
                    <UserList
                        users={users}
                        roomId={roomId}
                        localUserId={user.id}
                        localUserName={user.name}
                    />
                    {/* Chat panel */}
                    <div className="flex min-h-[380px] flex-1 flex-col overflow-hidden rounded-xl border border-white/10">
                        <ChatWindow
                            messages={messages}
                            localUserId={user.id}
                            onSendMessage={sendChat}
                        />
                    </div>
                </aside>
            </div>
        </main>
    );
};

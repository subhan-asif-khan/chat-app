import { useCallback, useEffect, useRef, useState } from 'react';
import { Authenticator } from '@aws-amplify/ui-react';
import { generateClient } from 'aws-amplify/data';
import type { Schema } from '../amplify/data/resource';
import { createRoom, currentUser, deleteRoom, type Me } from './api';

const client = generateClient<Schema>();
type Room = Schema['Room']['type'];
type Message = Schema['Message']['type'];

const MAX_MESSAGE = 1000;

function byTime(a: Message, b: Message) {
  return (a.createdAt ?? '').localeCompare(b.createdAt ?? '');
}

function timeOf(iso?: string | null) {
  return iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
}

function Chat({ signOut }: { signOut: () => void }) {
  const [me, setMe] = useState<Me>({ sub: '', email: '', groups: [] });
  const [rooms, setRooms] = useState<Room[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState('');
  const [newRoom, setNewRoom] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const isAdmin = me.groups.includes('Admins');

  const loadRooms = useCallback(async () => {
    const { data, errors } = await client.models.Room.list({ limit: 200 });
    if (errors?.length) return setError(errors[0].message);
    const sorted = [...data].sort((a, b) => a.name.localeCompare(b.name));
    setRooms(sorted);
    setActive((cur) => cur ?? sorted[0]?.slug ?? null);
  }, []);

  useEffect(() => {
    void currentUser().then(setMe);
    void loadRooms();
  }, [loadRooms]);

  // Load history for the active room, then stay live with subscriptions.
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    setMessages([]);
    void client.models.Message.listMessagesByRoom({ roomSlug: active }, { sortDirection: 'DESC', limit: 100 }).then(
      ({ data, errors }) => {
        if (cancelled) return;
        if (errors?.length) setError(errors[0].message);
        setMessages((live) => {
          const seen = new Set(live.map((m) => m.id));
          return [...data.filter((m) => !seen.has(m.id)), ...live].sort(byTime);
        });
      },
    );
    const created = client.models.Message.onCreate({ filter: { roomSlug: { eq: active } } }).subscribe({
      next: (m) => setMessages((cur) => (cur.some((x) => x.id === m.id) ? cur : [...cur, m].sort(byTime))),
      error: (e) => setError(String(e?.error?.errors?.[0]?.message ?? e)),
    });
    const deleted = client.models.Message.onDelete({ filter: { roomSlug: { eq: active } } }).subscribe({
      next: (m) => setMessages((cur) => cur.filter((x) => x.id !== m.id)),
    });
    return () => {
      cancelled = true;
      created.unsubscribe();
      deleted.unsubscribe();
    };
  }, [active]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  const send = async () => {
    const content = draft.trim();
    if (!content || !active) return;
    if (content.length > MAX_MESSAGE) return setError(`Messages are limited to ${MAX_MESSAGE} characters.`);
    setDraft('');
    const { errors } = await client.models.Message.create({
      roomSlug: active,
      content,
      senderName: me.email.split('@')[0] || 'user',
    });
    if (errors?.length) setError(errors[0].message);
  };

  const removeMessage = async (m: Message) => {
    const { errors } = await client.models.Message.delete({ id: m.id });
    if (errors?.length) setError(errors[0].message);
  };

  const addRoom = async () => {
    if (!newRoom.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const room = await createRoom(newRoom.trim(), '');
      setNewRoom('');
      await loadRooms();
      setActive(room.slug);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const removeRoom = async (slug: string) => {
    setBusy(true);
    try {
      await deleteRoom(slug);
      setActive(null);
      await loadRooms();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const activeRoom = rooms.find((r) => r.slug === active);

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <h1>Chat Rooms</h1>
          <p className="muted small">
            {me.email}
            <br />
            {me.groups.length ? me.groups.join(', ') : 'no group yet'}
          </p>
        </div>
        <nav className="rooms">
          {rooms.length === 0 && <p className="muted small">No rooms yet. Create the first one.</p>}
          {rooms.map((r) => (
            <button key={r.slug} className={`room ${r.slug === active ? 'on' : ''}`} onClick={() => setActive(r.slug)}>
              # {r.name}
            </button>
          ))}
        </nav>
        <form
          className="new-room"
          onSubmit={(e) => {
            e.preventDefault();
            void addRoom();
          }}
        >
          <input
            value={newRoom}
            onChange={(e) => setNewRoom(e.target.value)}
            placeholder="New room name"
            maxLength={40}
            disabled={busy}
          />
          <button className="primary" disabled={busy || !newRoom.trim()}>
            Create
          </button>
        </form>
        <button className="ghost" onClick={signOut}>
          Sign out
        </button>
      </aside>

      <main className="chat">
        <header className="chat-head">
          <h2>{activeRoom ? `# ${activeRoom.name}` : 'Pick or create a room'}</h2>
          {isAdmin && activeRoom && (
            <button className="danger" disabled={busy} onClick={() => void removeRoom(activeRoom.slug)}>
              Delete room
            </button>
          )}
        </header>

        {error && (
          <p className="msg error" onClick={() => setError(null)}>
            {error} <span className="small">(dismiss)</span>
          </p>
        )}

        <section className="messages">
          {activeRoom && messages.length === 0 && <p className="muted">No messages yet. Say hello.</p>}
          {messages.map((m) => {
            // Amplify stores the owner as "<sub>::<username>"; compare the verified user ID, not the display name.
            const mine = !!me.sub && (m.owner ?? '').split('::')[0] === me.sub;
            return (
              <div key={m.id} className={`bubble ${mine ? 'mine' : ''}`}>
                <div className="meta">
                  <b>{m.senderName}</b> <span className="muted small">{timeOf(m.createdAt)}</span>
                  {(isAdmin || mine) && (
                    <button className="link danger" onClick={() => void removeMessage(m)}>
                      delete
                    </button>
                  )}
                </div>
                <div className="text">{m.content}</div>
              </div>
            );
          })}
          <div ref={bottomRef} />
        </section>

        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={activeRoom ? `Message #${activeRoom.name}` : 'Select a room first'}
            maxLength={MAX_MESSAGE}
            disabled={!activeRoom}
          />
          <button className="primary" disabled={!activeRoom || !draft.trim()}>
            Send
          </button>
        </form>
      </main>
    </div>
  );
}

export default function App() {
  return (
    <Authenticator loginMechanisms={['email']} signUpAttributes={['email']}>
      {({ signOut }) => <Chat signOut={() => signOut?.()} />}
    </Authenticator>
  );
}

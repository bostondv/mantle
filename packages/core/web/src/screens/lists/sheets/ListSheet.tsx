// The New list and Edit list dialogs for the Lists screen (opened from Lists.tsx). Saving a new list opens it. Archiving
// hides the list and unlinks its Google syncs; the Google lists themselves stay, so archiving asks first.
import { useState } from "preact/hooks";
import type {
  GoogleStatus,
  ListKind,
  MySyncsResponse,
  TaskListInfo,
} from "@fd/shared";
import {
  Button,
  Segmented,
  Select,
  Sheet,
  TextField,
  Toggle,
  confirmSheet,
  toast,
} from "@fd/ui";
import { api } from "../../../api.ts";
import { refresh, useQuery } from "../../../data.ts";
import { navigate } from "../../../router.ts";
import { NEW_LIST_CHOICE, taskChoices, toBind, useTasklists } from "../../settings/common.ts";
import styles from "./ListSheet.module.css";

const LISTS = "/api/lists";
const EMOJI = [
  "🛒",
  "🥦",
  "🍎",
  "🥛",
  "🍞",
  "🧀",
  "🍗",
  "🧺",
  "🧹",
  "🧼",
  "💊",
  "🎁",
  "🎂",
  "🎉",
  "🧸",
  "📚",
  "🎒",
  "✈️",
  "🧳",
  "🏕️",
  "🏠",
  "🔧",
  "🌱",
  "🐶",
  "🚗",
  "✅",
  "⭐",
  "❤️",
];
const SAVE_FAILED =
  "Couldn’t save that list. Check the connection and try again.";

export function ListSheet({
  list,
  close,
}: {
  list?: TaskListInfo;
  close: () => void;
}) {
  const editing = list !== undefined;
  const [title, setTitle] = useState(list?.title ?? "");
  const [emoji, setEmoji] = useState(list?.emoji ?? "");
  const [kind, setKind] = useState<ListKind>(list?.kind ?? "todo");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "archive" | null>(null);
  const [sync, setSync] = useState(false);
  const [target, setTarget] = useState(""); // the Google Tasks list to sync to, or the picker's "create new"
  // only an adult with Google connected can mirror a list (a kid or a frame has no /api/me/syncs)
  const status = useQuery<GoogleStatus>("/api/google/status", { poll: false });
  const mine = useQuery<MySyncsResponse>("/api/me/syncs", { poll: false });
  const canSync =
    !editing &&
    status.data.value?.me.connected === true &&
    mine.data.value !== undefined;
  const tasklists = useTasklists(canSync);

  async function save() {
    if (!title.trim()) return setError("Give the list a name.");
    if (canSync && sync && !target)
      return setError("Choose a Google Tasks list to sync to.");
    setBusy("save");
    setError(null);
    const body = { title: title.trim(), kind, emoji: emoji.trim() || null };
    try {
      if (list) {
        await api.patch(`${LISTS}/${encodeURIComponent(list.id)}`, body);
        await Promise.all([
          refresh(LISTS),
          refresh(`${LISTS}/${encodeURIComponent(list.id)}`),
        ]);
        toast("List saved");
        close();
      } else {
        const created = await api.post<TaskListInfo>(LISTS, body);
        let synced = true;
        if (canSync && sync) {
          try {
            await api.put(
              `${LISTS}/${encodeURIComponent(created.id)}/syncs/me`,
              toBind(target),
            );
          } catch {
            synced = false;
          }
        }
        await refresh(LISTS);
        toast(
          synced
            ? "List added"
            : "List added, but it couldn’t sync to Google Tasks. Try again in Settings, under Sync.",
          synced ? undefined : { kind: "error" },
        );
        close();
        navigate(`/lists/${encodeURIComponent(created.id)}`);
      }
    } catch {
      setError(SAVE_FAILED);
      setBusy(null);
    }
  }

  async function archive() {
    if (!list) return;
    const ok = await confirmSheet({
      title: `Archive ${list.title}?`,
      body: "The list is hidden and its items are kept. Lists it synced with in Google Tasks stay there, unlinked.",
      confirmLabel: "Archive",
    });
    if (!ok) return;
    setBusy("archive");
    try {
      await api.del(`${LISTS}/${encodeURIComponent(list.id)}`);
      await refresh(LISTS);
      toast("List archived");
      close();
      navigate("/lists", { replace: true });
    } catch {
      setError(
        "Couldn’t archive that list. Check the connection and try again.",
      );
      setBusy(null);
    }
  }

  return (
    <Sheet
      title={editing ? "Edit list" : "New list"}
      onClose={close}
      footer={
        <>
          {editing ? (
            <Button
              variant="ghost"
              class={styles.archive}
              onClick={() => void archive()}
              disabled={busy !== null}
              loading={busy === "archive"}
            >
              Archive list
            </Button>
          ) : null}
          <Button
            variant="primary"
            size="lg"
            onClick={() => void save()}
            disabled={busy !== null}
            loading={busy === "save"}
          >
            {editing ? "Save" : "Add list"}
          </Button>
        </>
      }
    >
      <div class={styles.stack}>
        <div class={styles.name}>
          <input
            class={styles.emoji}
            aria-label="Emoji"
            value={emoji}
            maxLength={8}
            placeholder="🛒"
            onInput={(e) => setEmoji(e.currentTarget.value)}
          />
          <TextField
            aria-label="List name"
            placeholder="What is the list?"
            maxLength={120}
            value={title}
            autoFocus
            onValue={setTitle}
          />
        </div>
        <div class={styles.emojis} role="group" aria-label="List icon">
          {EMOJI.map((e) => (
            <button
              key={e}
              type="button"
              class={`${styles.emojiOpt}${emoji === e ? ` ${styles.emojiOn}` : ""}`}
              aria-pressed={emoji === e}
              aria-label={`Icon ${e}`}
              onClick={() => setEmoji(emoji === e ? "" : e)}
            >
              {e}
            </button>
          ))}
        </div>
        <Segmented
          label="Kind"
          options={[
            { value: "shopping" as const, label: "Shopping", icon: "shopping-cart" },
            { value: "todo" as const, label: "To-do", icon: "square-check-big" },
          ]}
          value={kind}
          onChange={setKind}
        />
        <p class={styles.hint}>
          {kind === "shopping"
            ? "Tick items off and edit them in place. Can be the grocery list in Settings."
            : "Stars, descriptions, due dates and a detail view."}
        </p>
        {canSync ? (
          <>
            <div class={styles.syncRow}>
              <span>
                <b>Sync to Google Tasks</b>
                <small>Mirror it into one of your Google Tasks lists.</small>
              </span>
              <Toggle
                checked={sync}
                onChange={setSync}
                label="Sync to Google Tasks"
                disabled={busy !== null}
              />
            </div>
            {sync ? (
              <Select
                aria-label="Google Tasks list"
                value={target}
                disabled={busy !== null}
                onValue={setTarget}
                options={[{ value: "", label: "Choose a list…" }, NEW_LIST_CHOICE, ...taskChoices(tasklists.data.value)]}
              />
            ) : null}
          </>
        ) : null}
        {error ? (
          <p class={styles.err} role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Sheet>
  );
}

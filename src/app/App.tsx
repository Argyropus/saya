import {
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { components } from "../contract/decoded";
import { Coordinator } from "../coordination/coordinator";
import { browserPlatform } from "../coordination/platform";
import { BoundedCache } from "../core/cache";
import { ContextWindows } from "../core/context";
import { Reconciler } from "../core/reconcile";
import { ReadStateSync } from "../core/readState";
import type { ClientStores, Immutable } from "../core/stores";
import {
  AgentActivity,
  AgentToolsState,
  agentSourceOf,
  createAgentTools,
  useAgentTools,
} from "../features/agent";
import { AttachmentsPanel, AttachmentsToggle } from "../features/attachments";
import { Composer } from "../features/composer";
import { ConnectionScreen } from "../features/connection";
import {
  COVERED_SETTING_KEY,
  CoveredMessagesState,
} from "../features/covered/state";
import { DigestEntry } from "../features/digest";
import icon from "../features/digest/DigestEntry.module.css";
import { HistorySource } from "../features/history/source";
import { NoticeBar } from "../features/notice";
import { RecapEntry } from "../features/recap";
import { RoomsPane, useCatalog, useSlice } from "../features/rooms";
import { useAppliedTheme } from "../features/theme";
import { ThreadPane } from "../features/thread";
import { YearAgo } from "../features/yearago";
import { HttpClient } from "../transport/http";
import { Cat, COPY, cx, RoomAvatar } from "../ui";
import styles from "./App.module.css";

// The adapter views and the adapter contract's validators load only when opened.
const AdapterOutlet = lazy(() => import("./AdapterOutlets"));
const SettingsOutlet = lazy(() => import("./SettingsOutlet"));
const Inbox = lazy(() => import("../features/inbox"));

import type { KakaoStatus } from "../features/adapters";
import { useAdapterTabs } from "./adapterTabs";
import { ListTabs } from "./ListTabs";
import { nothingConnected } from "./nothingConnected";
import { Rail } from "./Rail";
import {
  ADAPTERS_HASH,
  type ListMode,
  listHash,
  listModeOf,
  type Route,
  sameMode,
  useRoute,
} from "./routes";

/** Everything a tab holds in memory. Nothing here touches disk. */
export type Session = {
  http: HttpClient;
  cache: BoundedCache;
  stores: ClientStores;
  /** Per-room newest windows: which limit each room asks for and what is in flight. */
  windows: ContextWindows;
  /** Orders `/context` replies against live `/stream` records for the same room. */
  reconciler: Reconciler;
  readState: ReadStateSync;
  /** A room's newest-1000 window, shared by the features that look back further than the wall. */
  history: HistorySource;
  /**
   * Builds the `/stream` subscription: one connection for the whole browser,
   * elected across tabs. A `Coordinator` holds a Web Lock and its `stop()` is
   * terminal, so each mount gets a fresh one rather than restarting a dead one.
   */
  createCoordinator: () => Coordinator;
};

export function createSession(showCovered = false): Session {
  const http = new HttpClient(showCovered);
  const cache = new BoundedCache();
  // Windows load through the reconciler so a context reply can never overwrite
  // a newer row the stream already delivered.
  const reconciler = new Reconciler(cache, { http });
  const windows = new ContextWindows(reconciler, cache);
  const readState = new ReadStateSync((rooms) => cache.stores.setReadStates(rooms));
  const createCoordinator = () =>
    new Coordinator({
      platform: browserPlatform(),
      apply(records) {
        const refill = new Set<string>();
        for (const { event } of records) {
          if (event.type === "read_state") {
            readState.refresh();
            continue;
          }
          if (event.type === "ready") readState.refresh();
          reconciler.accept(
            event.type === "oversize-gap"
              ? // A record the ring could not carry is a discarded frame by any
                // other name: the following cursor turns it into a stated gap.
                { type: "discarded-frame", bytes: event.bytes }
              : event,
          );
          if (
            showCovered &&
            event.type === "message" &&
            cache.getSnapshot().activeRoomId === event.data.message.roomId &&
            event.data.message.covered === "safebot" &&
            event.data.message.text === "" &&
            cache.stores.getSnapshot(
              `message.${event.data.message.roomId}.${event.data.message.id}`,
            )?.text === ""
          )
            refill.add(event.data.message.roomId);
        }
        // /stream has no ShowCovered parameter. Refill only the active room through
        // their existing newest-N context window, never an invented messageId query.
        for (const roomId of refill) windows.refresh(roomId);
      },
      // Resume by cursor, never Last-Event-ID: one `since=roomId:logId` per room.
      query() {
        const params = new URLSearchParams({ readState: "1" });
        for (const [roomId, logId] of Object.entries(
          reconciler.resume().cursor,
        ))
          params.append("since", `${roomId}:${logId}`);
        return params;
      },
    });
  return {
    http,
    cache,
    stores: cache.stores,
    windows,
    reconciler,
    readState,
    history: new HistorySource(http),
    createCoordinator,
  };
}

const APP_COPY = {
  pick: "대화를 선택하세요",
  back: "목록으로",
  untitled: "대화",
  direct: "1:1 대화",
  members: (count: number) => `멤버 ${count}명`,
  retry: "다시 확인",
  networkTitle: "브리지에 연결할 수 없습니다",
  networkBody:
    "프록시가 응답하지 않습니다. 프록시와 코어가 실행 중인지 확인하세요.",
  protocolTitle: "브리지 응답을 해석할 수 없습니다",
  protocolBody:
    "프록시 뒤의 응답이 계약과 다릅니다. 프록시 대상과 코어 버전을 확인하세요.",
  capacityTitle: "목록이 표시 가능한 범위를 넘었습니다",
  capacityBody: (limit: string) =>
    `카탈로그 응답이 이 클라이언트의 ${limit} 정책을 넘어 표시하지 않았습니다.`,
  toAdapters: "다른 메신저 연결 보기",
  all: "전체",
} as const;

/**
 * The line under the room title. Every word comes from a member the contract
 * actually carries — `readable`, `kind`, `memberCount` — and the line is absent
 * when none of them applies rather than filled with a guess.
 */
function roomSubtitle(
  room: Immutable<components["schemas"]["Room"]> | undefined,
): string | null {
  if (!room) return null;
  if (!room.readable) return COPY.unreadable;
  if (room.kind === "direct") return APP_COPY.direct;
  if (room.memberCount > 0) return APP_COPY.members(room.memberCount);
  return null;
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <main className={styles.notice} data-ui="app-notice">
      {children}
      {/* The KakaoTalk core being down does not close the other messengers. */}
      <a className={styles.noticeLink} href={ADAPTERS_HASH}>
        {APP_COPY.toAdapters}
      </a>
    </main>
  );
}

function EmptyOutlet() {
  return (
    <div className={styles.empty}>
      <Cat height={48} />
      {/* A custom theme's mascot takes the cat's place (src/features/theme/apply.ts). */}
      <span
        className={styles.mascot}
        data-ui="theme-mascot"
        aria-hidden="true"
      />
      <p>{APP_COPY.pick}</p>
    </div>
  );
}

/**
 * Where the thread mounts: the header the mobile view needs (a way back and
 * the room title as the h1) above the conversation wall, which owns its scroll.
 */
function RoomOutlet({
  stores,
  windows,
  http,
  history,
  roomId,
  backHref,
  refreshCatalog,
}: {
  stores: ClientStores;
  windows: ContextWindows;
  http: HttpClient;
  history: HistorySource;
  roomId: string;
  /** The list this room was opened from, for the mobile way back. */
  backHref: string;
  refreshCatalog: () => void;
}) {
  const snapshot = useSlice(stores, `room.${roomId}`);
  const subtitle = roomSubtitle(snapshot?.room);
  const [sendToEnd, setSendToEnd] = useState<{ roomId: string } | null>(null);
  const onSendStarted = useCallback(() => setSendToEnd({ roomId }), [roomId]);
  // The side panel stays open across rooms, as a messenger's info pane does;
  // what it shows is keyed by the room inside it.
  const [info, setInfo] = useState(false);
  const panelId = useId();
  const toggle = useRef<HTMLDivElement>(null);
  const closeInfo = useCallback(() => {
    setInfo(false);
    toggle.current
      ?.querySelector<HTMLButtonElement>('[data-ui="attachments-open"]')
      ?.focus();
  }, []);
  return (
    <>
      <div className={styles.top}>
        <header className={styles.threadHead}>
          <a className={styles.back} href={backHref}>
            <span className="sr-only">{APP_COPY.back}</span>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M15 5l-7 7 7 7"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </a>
          <RoomAvatar
            name={snapshot?.room.title ?? APP_COPY.untitled}
            size={40}
            images={snapshot?.room.images}
          />
          <div className={styles.identity}>
            <h1 className={styles.title}>
              {snapshot?.room.title ?? APP_COPY.untitled}
            </h1>
            {subtitle ? <p className={styles.subtitle}>{subtitle}</p> : null}
          </div>
          <div className={styles.actions} ref={toggle}>
            <DigestEntry stores={stores} http={http} roomId={roomId} />
            <RecapEntry stores={stores} history={history} roomId={roomId} />
            <AttachmentsToggle
              className={icon.open}
              open={info}
              controls={panelId}
              onToggle={() => setInfo((open) => !open)}
            />
          </div>
        </header>
        <NoticeBar key={roomId} http={http} roomId={roomId} />
        <YearAgo history={history} roomId={roomId} />
      </div>
      <div className={styles.lower}>
        <div className={styles.conversation}>
          <ThreadPane
            stores={stores}
            windows={windows}
            roomId={roomId}
            http={http}
            sendToEnd={sendToEnd}
          />
          <Composer
            http={http}
            roomId={roomId}
            stores={stores}
            windows={windows}
            onSendStarted={onSendStarted}
            onSendSubmitted={refreshCatalog}
          />
        </div>
        {info ? (
          <AttachmentsPanel
            id={panelId}
            http={http}
            roomId={roomId}
            onClose={closeInfo}
          />
        ) : null}
      </div>
    </>
  );
}

/** The KakaoTalk catalog phase in the words the 연결 card uses. */
function kakaoStatusOf(
  phase: ReturnType<typeof useCatalog>["phase"],
  rooms: number,
): KakaoStatus {
  switch (phase.kind) {
    case "loading":
      return { kind: "checking" };
    case "ready":
      return { kind: "connected", rooms };
    case "unreachable":
      return { kind: phase.reason === "protocol" ? "protocol" : "unreachable" };
    case "over-capacity":
      return { kind: "over-capacity" };
    case "failed":
      switch (phase.state.kind) {
        case "unauthorized":
          return { kind: "refused", code: "UNAUTHORIZED" };
        case "permission-required":
          return { kind: "refused", code: "PERMISSION_REQUIRED" };
        case "host-not-ready":
        case "default":
          return { kind: "refused", code: phase.state.code };
        default:
          return { kind: "checking" };
      }
  }
}

/**
 * Which list sits beside a room: the one the route names, or for a room the
 * list it was opened from (전체 stays 전체; otherwise the room's own messenger).
 */
function modeFor(route: Route, last: ListMode): ListMode | null {
  const named = listModeOf(route);
  if (named) return named;
  if (route.kind === "settings") return null;
  if (last.kind === "all") return last;
  if (route.kind === "adapter-room")
    return { kind: "adapter", adapterId: route.adapterId };
  return { kind: "kakao" };
}

/**
 * The composition root: one session, the hash route, the catalog request, and
 * the panes. The shell is 100dvh and never scrolls; the list and the
 * conversation wall own their own scrolling. 카카오 keeps the whole-screen
 * notice when the core cannot answer; 전체 and the adapter lists do not wait
 * on it, because the adapters are separate upstreams.
 */
export function App({ session }: { session?: Session }) {
  const [covered] = useState(() => new CoveredMessagesState());
  const showCovered = useSyncExternalStore(
    covered.subscribe,
    covered.getSnapshot,
    covered.getSnapshot,
  );
  // A preference change replaces every in-memory reader/cache together. OFF
  // cannot keep displaying a revealed context or digest while a refresh waits.
  const own = useMemo(
    () =>
      session?.http.showCovered === showCovered
        ? session
        : createSession(showCovered),
    [session, showCovered],
  );
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === COVERED_SETTING_KEY || event.key === null)
        covered.sync();
    };
    window.addEventListener("storage", sync);
    covered.sync();
    return () => window.removeEventListener("storage", sync);
  }, [covered]);
  const [agent] = useState(() => new AgentToolsState());
  const tools = useMemo(
    () => () => createAgentTools(agentSourceOf(own.stores, own.http)),
    [own],
  );
  useAgentTools(agent, tools);
  const onTheme = useAppliedTheme();
  const route = useRoute();
  const { phase, reload, refresh } = useCatalog(own.http, own.cache);
  useEffect(() => {
    if (phase.kind !== "ready") return;
    return own.readState.start();
  }, [own, phase.kind]);
  const adapterState = useAdapterTabs();
  const adapters = adapterState.tabs;
  const kakaoVisible = phase.kind === "loading" || phase.kind === "ready";
  const [last, setLast] = useState<ListMode>({ kind: "all" });
  const mode = modeFor(route, last);
  const roomId = route.kind === "room" ? route.roomId : null;

  useEffect(() => {
    const named = listModeOf(route);
    if (named && !sameMode(named, last)) setLast(named);
  }, [route, last]);

  // The active room is pinned against eviction and keeps the larger window.
  useEffect(() => {
    own.cache.selectRoom(roomId);
  }, [own, roomId]);

  // One `/stream` per browser, elected across tabs. Without this the screen
  // only ever shows what a `/context` request happened to fetch.
  useEffect(() => {
    const coordinator = own.createCoordinator();
    void coordinator.start();
    return () => {
      own.windows.closeAll();
      void coordinator.stop();
    };
  }, [own]);

  if (mode === null)
    return (
      <div className={styles.shell} data-ui="app" data-route="settings">
        <Rail
          className={styles.rail}
          stores={own.stores}
          mode={null}
          page="settings"
          kakaoVisible={kakaoVisible}
          adapters={adapters}
        />
        <main className={cx(styles.thread, styles.wide)} data-ui="settings">
          <Suspense fallback={null}>
            <SettingsOutlet
              tab={route.kind === "settings" ? route.tab : "theme"}
              agent={agent}
              onTheme={onTheme}
              kakao={kakaoStatusOf(
                phase,
                own.stores.getSnapshot("rooms.order").length,
              )}
              onKakaoRetry={reload}
              showCovered={showCovered}
              onShowCovered={(enabled) => covered.setEnabled(enabled)}
            />
          </Suspense>
        </main>
      </div>
    );

  if (mode.kind === "kakao" && phase.kind === "failed")
    return (
      <Notice>
        <ConnectionScreen state={phase.state} onRetry={reload} />
      </Notice>
    );
  if (
    mode.kind === "kakao" &&
    (phase.kind === "unreachable" || phase.kind === "over-capacity")
  ) {
    const protocol =
      phase.kind === "unreachable" && phase.reason === "protocol";
    const title =
      phase.kind === "over-capacity"
        ? APP_COPY.capacityTitle
        : protocol
          ? APP_COPY.protocolTitle
          : APP_COPY.networkTitle;
    const body =
      phase.kind === "over-capacity"
        ? APP_COPY.capacityBody(
            `${own.cache.limits.catalogBytes / (1024 * 1024)} MiB`,
          )
        : protocol
          ? APP_COPY.protocolBody
          : APP_COPY.networkBody;
    return (
      <Notice>
        <section aria-labelledby="catalog-heading">
          <h1 id="catalog-heading">{title}</h1>
          <p>{body}</p>
          <button type="button" onClick={reload}>
            {APP_COPY.retry}
          </button>
        </section>
      </Notice>
    );
  }

  if (mode.kind === "all" && nothingConnected(phase.kind, adapterState))
    return (
      <div
        className={styles.shell}
        data-ui="app"
        data-route="no-messenger"
        data-list="all"
      >
        <Rail
          className={styles.rail}
          stores={own.stores}
          mode={mode}
          kakaoVisible={kakaoVisible}
          adapters={adapters}
        />
        <div className={cx(styles.wide, styles.disconnected)}>
          <ListTabs
            mode={mode}
            adapters={adapters}
            kakaoVisible={kakaoVisible}
          />
          <main className={cx(styles.notice, styles.connectionNotice)}>
            <section aria-labelledby="no-messenger-heading">
              <Cat height={48} />
              <h1 id="no-messenger-heading">연결된 메신저가 없습니다</h1>
              <p data-source="kakao">
                {phase.kind === "over-capacity"
                  ? "카카오톡 — 대화 목록이 표시 가능한 범위를 넘었습니다."
                  : "카카오톡 — 코어(kanao·kamado serve)가 응답하지 않습니다."}
              </p>
              {adapters.map(({ id, name, connection }) => (
                <p key={id} data-source={id}>
                  {name} —{" "}
                  {connection.kind === "incompatible"
                    ? "버전이 맞지 않습니다."
                    : connection.kind === "refused"
                      ? connection.code === "UNAUTHORIZED"
                        ? "인증이 필요합니다."
                        : "연결이 거절되었습니다."
                      : "응답하지 않습니다."}
                </p>
              ))}
              {adapterState.index === "unconfigured" ? (
                <p data-source="adapter-index">
                  설정된 어댑터가 없습니다 (SAYA_ADAPTERS).
                </p>
              ) : adapterState.index === "unreachable" ? (
                <p data-source="adapter-index">
                  어댑터 목록 — 응답하지 않습니다.
                </p>
              ) : null}
              <p>연결에서 설정을 확인하세요.</p>
              <button
                type="button"
                onClick={() => {
                  reload();
                  adapterState.retry();
                }}
              >
                {APP_COPY.retry}
              </button>
            </section>
            <a className={styles.noticeLink} href={ADAPTERS_HASH}>
              연결
            </a>
          </main>
        </div>
      </div>
    );

  const back = listHash(mode);
  const tabs = (
    <ListTabs mode={mode} adapters={adapters} kakaoVisible={kakaoVisible} />
  );
  const thread = route.kind === "room" || route.kind === "adapter-room";
  const list =
    mode.kind === "kakao" ? (
      <RoomsPane
        className={styles.list}
        stores={own.stores}
        activeRoomId={roomId}
        loading={phase.kind === "loading"}
      />
    ) : (
      <Suspense fallback={null}>
        <Inbox
          className={styles.list}
          stores={own.stores}
          mode={mode}
          adapters={adapters}
          kakao={{
            state:
              phase.kind === "ready"
                ? "ready"
                : phase.kind === "loading"
                  ? "loading"
                  : "unavailable",
            onRetry: reload,
          }}
          active={
            route.kind === "room"
              ? { provider: "kakao", roomId: route.roomId }
              : route.kind === "adapter-room"
                ? { provider: route.adapterId, roomId: route.roomId }
                : null
          }
          heading={
            mode.kind === "all"
              ? APP_COPY.all
              : (adapters.find((tab) => tab.id === mode.adapterId)?.name ??
                mode.adapterId)
          }
        />
      </Suspense>
    );

  return (
    <div
      className={styles.shell}
      data-ui="app"
      data-route={thread ? "room" : "rooms"}
      data-list={mode.kind}
    >
      <Rail
        className={styles.rail}
        stores={own.stores}
        mode={mode}
        kakaoVisible={kakaoVisible}
        adapters={adapters}
      />
      {/* The tabs sit above the list, outside its navigation, so the list stays the rooms alone. */}
      <div className={cx(styles.list, styles.listColumn)}>
        {tabs}
        {list}
      </div>
      <main className={styles.thread} data-ui="thread-outlet">
        {route.kind === "room" ? (
          <RoomOutlet
            stores={own.stores}
            windows={own.windows}
            http={own.http}
            history={own.history}
            roomId={route.roomId}
            backHref={back}
            refreshCatalog={refresh}
          />
        ) : route.kind === "adapter-room" ? (
          <Suspense fallback={null}>
            <AdapterOutlet
              key={`${route.adapterId}/${route.roomId}`}
              adapterId={route.adapterId}
              roomId={route.roomId}
              backHref={back}
            />
          </Suspense>
        ) : (
          <EmptyOutlet />
        )}
      </main>
      <AgentActivity state={agent} />
    </div>
  );
}

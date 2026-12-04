import {
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import AngelIcon from "../../ui/AngelIcon";
import "./ConversationsPanel.css";

// ANGEL_CONVERSATIONS_BY_ATTENDANCE_FRONTEND_V3

type AdminApiRequest = <T>(
  path: string,
  options?: RequestInit,
) => Promise<T>;

type ConversationsPanelProps = {
  apiRequest: AdminApiRequest;
};

type ConversationStatus =
  | "todos"
  | "agendado"
  | "recepcao"
  | "expirado"
  | "encerrado"
  | "em_andamento";

type ReachedStage = "todas" | "horarios" | "medicos" | "especialidades" | "restante";

const REACHED_STAGE_LABELS: Record<ReachedStage, string> = {
  todas: "Todas as etapas",
  horarios: "Exibiu horários",
  medicos: "Exibiu médicos",
  especialidades: "Exibiu especialidades",
  restante: "Restante",
};

type PeriodMode =
  | "1"
  | "7"
  | "30"
  | "custom";

type Filters = {
  phone: string;
  period: PeriodMode;
  startDate: string;
  endDate: string;
  status: ConversationStatus;
  reachedStage: ReachedStage;
};

type ConversationItem = {
  clienteId: number | null;
  clienteNome: string | null;
  sessionId: string;
  telefone: string | null;
  firstAt: string;
  lastAt: string;
  logCount: number;
  inboundCount: number;
  outboundCount: number;
  hasError: boolean;
  referredReception?: boolean;
  expired?: boolean;
  booked: boolean;
  status: ConversationStatus;
  reachedStage?: ReachedStage;
  lastStatus: string | null;
  lastStage: string | null;
  lastIntent: string | null;
  lastInboundText: string | null;
  lastOutboundText: string | null;
};

type ConversationMessage = {
  id: string;
  sourceLogId: string;
  createdAt: string;
  direction: "inbound" | "outbound";
  author: "patient" | "angel";
  senderLabel?: string;
  text: string;
  messageId: string | null;
};

type ConversationSummary = {
  clienteId: number | null;
  clienteNome: string | null;
  sessionId: string;
  telefone: string | null;
  firstAt: string;
  lastAt: string;
  totalLogs: number;
  returnedLogs: number;
  returnedMessages: number;
  suppressedTechnicalDuplicates: number;
  truncated: boolean;
  transcriptTruncated: boolean;
  booked: boolean;
  hasError: boolean;
  referredReception?: boolean;
  expired?: boolean;
  status: ConversationStatus;
  lastStatus: string | null;
  lastStage: string | null;
  lastIntent: string | null;
};

type FlowTimeline = {
  events: Array<{
    id: string;
    flowSessionId?: string;
    createdAt: string;
    eventType: string;
    screenId: string | null;
    screenLabel: string | null;
    description: string;
    source: "recorded_event" | "historical_context" | "operational_summary";
    value?: string | null;
    field?: string | null;
    valueStatus?: "recorded" | "protected" | "unavailable" | null;
    occurrences?: number;
  }>;
  truncated: boolean;
  provenance: string;
};

type HumanTakeoverStatus = {
  status: "available" | "active" | "unavailable";
  flowOutcome?: "recepcao" | "expirado" | null;
  reason: string | null;
  canAssume: boolean;
  canSend: boolean;
  ownedByMe: boolean;
  takeoverId: number | null;
  operatorName: string | null;
  lastInboundAt: string | null;
  windowExpiresAt: string | null;
  remainingSeconds: number;
};
type ConversationDetail = {
  conversation: ConversationSummary;
  messages: ConversationMessage[];
  flowTimeline?: FlowTimeline | null;
  logs?: unknown[];
  humanTakeover?: HumanTakeoverStatus | null;
};
type ActivityEntry =
  | { kind: "message"; id: string; createdAt: string; message: ConversationMessage }
  | { kind: "flow"; id: string; createdAt: string; event: FlowTimeline["events"][number]; repeatCount?: number };

function buildOperationalActivity(detail: ConversationDetail): ActivityEntry[] {
  const messages: ActivityEntry[] = detail.messages.map((message) => ({
    kind: "message", id: "message:" + message.id, createdAt: message.createdAt, message,
  }));
  const flowEvents: ActivityEntry[] = (detail.flowTimeline?.events ?? [])
    .filter((event) => event.eventType === "operational_input" ||
      event.source === "historical_context" ||
      event.source === "operational_summary")
    .map((event) => ({
      kind: "flow", id: "flow:" + event.id, createdAt: event.createdAt, event,
    }));
  const sorted = [...messages, ...flowEvents].sort(
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) ||
      a.id.localeCompare(b.id),
  );
  const grouped: ActivityEntry[] = [];
  // Consecutive unrecorded retries should not become four identical cards.
  // Preserve their number and last time without inventing the missing text.
  for (const item of sorted) {
    const prev = grouped[grouped.length - 1];
    if (item.kind === "flow" && prev?.kind === "flow" &&
        item.event.eventType === "operational_input" &&
        prev.event.eventType === "operational_input" &&
        item.event.valueStatus && item.event.valueStatus !== "recorded" &&
        item.event.valueStatus === prev.event.valueStatus &&
        item.event.field === prev.event.field &&
        item.event.flowSessionId === prev.event.flowSessionId &&
        Date.parse(item.createdAt) - Date.parse(prev.createdAt) <= 600_000) {
      grouped[grouped.length - 1] = {
        ...prev,
        createdAt: item.createdAt,
        repeatCount: (prev.repeatCount ?? 1) + 1,
      };
    } else grouped.push(item);
  }
  return grouped;
}

function buildRecoverySnapshot(detail: ConversationDetail) {
  const fields: Record<string, string> = {};
  const issues: FlowTimeline["events"] = [];
  const all = detail.flowTimeline?.events ?? [];
  // Multiple Flow sessions can appear in the same WhatsApp episode. Avoid
  // showing an earlier session's choices as the current patient's choices.
  const latestLaunch = [...all]
    .filter(event => event.eventType === "flow_launch" && event.flowSessionId)
    .sort((a,b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
  const latestSessionId = latestLaunch?.flowSessionId ??
    [...all].reverse().find(event => event.flowSessionId)?.flowSessionId;
  for (const event of all) {
    if (latestSessionId && event.flowSessionId !== latestSessionId) continue;
    if (event.source === "operational_summary") {
      issues.push(event);
    } else if (event.value && event.field) {
      // Last value recorded, not a confirmed eligibility/coverage decision.
      fields[event.field] = event.value;
    }
  }
  return { fields, issues: issues.slice(-3) };
}


type ConversationList = {
  stageCounts?: Record<ReachedStage, number>;
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
  items: ConversationItem[];
};

const BUSINESS_TIME_ZONE =
  "America/Sao_Paulo";

function unwrap<T>(payload: unknown): T {
  if (
    payload &&
    typeof payload === "object" &&
    !Array.isArray(payload)
  ) {
    const record =
      payload as Record<string, unknown>;

    if (
      record.ok === true &&
      record.data !== undefined
    ) {
      return record.data as T;
    }
  }

  return payload as T;
}

function businessToday(): string {
  return new Intl.DateTimeFormat(
    "en-CA",
    {
      timeZone: BUSINESS_TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    },
  ).format(new Date());
}

function formatDateTime(
  value?: string | null,
): string {
  if (!value) return "—";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return date.toLocaleString(
    "pt-BR",
    {
      timeZone: BUSINESS_TIME_ZONE,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    },
  );
}

function formatPhone(
  value?: string | null,
): string {
  const original = String(
    value || "",
  ).trim();

  const digits =
    original.replace(/\D/g, "");

  const local =
    digits.startsWith("55")
      ? digits.slice(2)
      : digits;

  if (local.length === 11) {
    return `(${local.slice(
      0,
      2,
    )}) ${local.slice(
      2,
      7,
    )}-${local.slice(7)}`;
  }

  if (local.length === 10) {
    return `(${local.slice(
      0,
      2,
    )}) ${local.slice(
      2,
      6,
    )}-${local.slice(6)}`;
  }

  return (
    original ||
    "Telefone não identificado"
  );
}

function statusLabel(
  value: ConversationStatus,
): string {
  switch (value) {
    case "agendado":
      return "Agendado";

    case "recepcao":
      return "Recepção";

    case "expirado":
      return "Expirado";

    case "encerrado":
      return "Encerrado";

    case "em_andamento":
      return "Em andamento";

    default:
      return "Todos";
  }
}

function preview(
  item: ConversationItem,
): string {
  return (
    item.lastInboundText ||
    item.lastOutboundText ||
    "Conversa sem texto disponível."
  );
}

export default function ConversationsPanel({
  apiRequest,
}: ConversationsPanelProps) {
  const today = useMemo(
    () => businessToday(),
    [],
  );

  const initialFilters =
    useMemo<Filters>(
      () => ({
        phone: "",
        period: "1",
        startDate: today,
        endDate: today,
        status: "todos",
        reachedStage: "todas",
      }),
      [today],
    );

  const [filters, setFilters] =
    useState<Filters>(
      initialFilters,
    );

  const [appliedFilters, setAppliedFilters] =
    useState<Filters>(
      initialFilters,
    );

  const [page, setPage] =
    useState(1);

  const [list, setList] =
    useState<ConversationList | null>(
      null,
    );

  const [
    selectedSessionId,
    setSelectedSessionId,
  ] = useState<string | null>(
    null,
  );

  /*
   * session_id não identifica mais visualmente
   * um atendimento.
   *
   * firstAt distingue cada episódio.
   */
  const [
    selectedEpisodeStartAt,
    setSelectedEpisodeStartAt,
  ] = useState<string | null>(
    null,
  );
  const [selectedEpisodeEndAt, setSelectedEpisodeEndAt] = useState<string | null>(null);
  const [humanText, setHumanText] = useState("");
  const [humanBusy, setHumanBusy] = useState(false);
  const [humanNotice, setHumanNotice] = useState("");
  const [humanSendUncertain, setHumanSendUncertain] = useState(false);
  const [liveNow, setLiveNow] = useState(() => Date.now());
  useEffect(() => {
    const interval = window.setInterval(() => setLiveNow(Date.now()), 20000);
    return () => window.clearInterval(interval);
  }, []);


  const [detail, setDetail] =
    useState<ConversationDetail | null>(
      null,
    );

  const [loading, setLoading] =
    useState(true);

  const [
    detailLoading,
    setDetailLoading,
  ] = useState(false);

  const [error, setError] =
    useState("");

  const validateFilters =
    useCallback(
      (value: Filters) => {
        if (
          value.period === "custom"
        ) {
          if (
            !value.startDate ||
            !value.endDate
          ) {
            throw new Error(
              "Informe a data inicial e a data final.",
            );
          }

          if (
            value.startDate >
            value.endDate
          ) {
            throw new Error(
              "A data inicial não pode ser posterior à data final.",
            );
          }
        }
      },
      [],
    );

  const buildParams =
    useCallback(() => {
      const params =
        new URLSearchParams();

      if (
        appliedFilters.period ===
        "custom"
      ) {
        params.set(
          "startDate",
          appliedFilters.startDate,
        );

        params.set(
          "endDate",
          appliedFilters.endDate,
        );
      } else {
        params.set(
          "days",
          appliedFilters.period,
        );
      }

      if (
        appliedFilters.phone.trim()
      ) {
        params.set(
          "q",
          appliedFilters.phone.trim(),
        );
      }

      if (
        appliedFilters.status !==
        "todos"
      ) {
        params.set(
          "status",
          appliedFilters.status,
        );
      }
      if (appliedFilters.reachedStage !== "todas") {
        params.set("reachedStage",appliedFilters.reachedStage);
      }

      params.set(
        "page",
        String(page),
      );

      params.set(
        "pageSize",
        "25",
      );

      return params;
    }, [
      appliedFilters,
      page,
    ]);

  const loadConversations =
    useCallback(async () => {
      setLoading(true);

      try {
        const params =
          buildParams();

        const payload =
          await apiRequest<unknown>(
            `/api/admin/operacao/conversas?${params.toString()}`,
          );

        setList(
          unwrap<ConversationList>(
            payload,
          ),
        );

        setError("");
      } catch (requestError) {
        setError(
          requestError instanceof Error
            ? requestError.message
            : "Não foi possível carregar as conversas.",
        );
      } finally {
        setLoading(false);
      }
    }, [
      apiRequest,
      buildParams,
    ]);

  useEffect(() => {
    void loadConversations();
  }, [loadConversations]);

  const applyFilters = () => {
    try {
      validateFilters(filters);

      setPage(1);
      setSelectedSessionId(null);
      setSelectedEpisodeStartAt(null);
      setSelectedEpisodeEndAt(null);
      setDetail(null);

      setAppliedFilters({
        ...filters,
      });

      setError("");
    } catch (filterError) {
      setError(
        filterError instanceof Error
          ? filterError.message
          : "Filtros inválidos.",
      );
    }
  };

  const openConversation =
    useCallback(
      async (
        sessionId: string,
        clienteId: number | null,
        episodeStartAt: string,
        episodeEndAt: string,
      ) => {
        setSelectedSessionId(
          sessionId,
        );

        setSelectedEpisodeStartAt(episodeStartAt);
        setSelectedEpisodeEndAt(episodeEndAt);
        setHumanNotice("");
        setHumanSendUncertain(false);
        setHumanText("");
        setDetailLoading(true);

        try {
          const params =
            new URLSearchParams();

          if (clienteId) {
            params.set(
              "clienteId",
              String(clienteId),
            );
          }

          params.set(
            "episodeStartAt",
            episodeStartAt,
          );

          params.set(
            "episodeEndAt",
            episodeEndAt,
          );

          const suffix =
            params.toString()
              ? `?${params.toString()}`
              : "";

          const payload =
            await apiRequest<unknown>(
              `/api/admin/operacao/conversas/${encodeURIComponent(
                sessionId,
              )}${suffix}`,
            );

          setDetail(
            unwrap<ConversationDetail>(
              payload,
            ),
          );

          setError("");
        } catch (requestError) {
          setDetail(null);

          setError(
            requestError instanceof Error
              ? requestError.message
              : "Não foi possível abrir a conversa.",
          );
        } finally {
          setDetailLoading(false);
        }
      },
      [apiRequest],
    );


  // Keep the operator's thread live without resetting the draft.
  // The original episode start is preserved; only the upper bound advances.
  useEffect(() => {
    if(detail?.humanTakeover?.status!=="active" || !selectedSessionId ||
       !selectedEpisodeStartAt || !detail.conversation.clienteId)return;
    let alive=true;
    const refresh=async()=>{
      const end=new Date().toISOString();
      const params=new URLSearchParams({
        clienteId:String(detail.conversation.clienteId),
        episodeStartAt:selectedEpisodeStartAt,
        episodeEndAt:end,
      });
      try{
        const payload=await apiRequest<unknown>(
          `/api/admin/operacao/conversas/${encodeURIComponent(selectedSessionId)}?${params.toString()}`,
        );
        if(alive){
          setSelectedEpisodeEndAt(end);
          setDetail(unwrap<ConversationDetail>(payload));
        }
      }catch{
        // Keep the last visible history and draft if the refresh fails.
      }
    };
    const timer=window.setInterval(()=>void refresh(),12000);
    return ()=>{alive=false;window.clearInterval(timer);};
  },[apiRequest,detail?.humanTakeover?.status,detail?.conversation.clienteId,
     selectedSessionId,selectedEpisodeStartAt]);

  const postHumanAction = async (
    action: "assumir" | "mensagens" | "concluir",
  ) => {
    if(!selectedSessionId || !selectedEpisodeStartAt || !selectedEpisodeEndAt ||
       !detail?.conversation.clienteId || humanBusy) return;
    const takeover=detail.humanTakeover;
    if(action==="mensagens" && (!takeover?.canSend || !takeover.takeoverId ||
       !humanText.trim() || humanSendUncertain))return;
    if(action==="concluir" && (!takeover?.ownedByMe || !takeover.takeoverId))return;
    if(action==="assumir" && !takeover?.canAssume)return;

    setHumanBusy(true);
    setHumanNotice("");
    try {
      const data: Record<string, unknown> = {
        clienteId:detail.conversation.clienteId,
        episodeStartAt:selectedEpisodeStartAt,episodeEndAt:selectedEpisodeEndAt,
      };
      if(action!=="assumir")data.takeoverId=takeover?.takeoverId;
      if(action==="mensagens"){
        data.text=humanText.trim();
        data.requestKey=crypto.randomUUID();
      }
      const payload=await apiRequest<unknown>(
        `/api/admin/operacao/conversas/${encodeURIComponent(selectedSessionId)}/${action}`,
        {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)},
      );
      unwrap(payload);
      if(action==="mensagens")setHumanText("");
      // Include incoming replies and manual outbound messages after the
      // original episode end, without changing the original episode start.
      await openConversation(selectedSessionId,detail.conversation.clienteId,
        selectedEpisodeStartAt,new Date().toISOString());
      setHumanNotice(action==="assumir"?"Conversa assumida. O Angel está pausado."
        :action==="concluir"?"Atendimento humano finalizado."
        :"Mensagem enviada pelo WhatsApp.");
    } catch(error){
      if(action==="mensagens")setHumanSendUncertain(true);
      setHumanNotice(error instanceof Error?error.message:"Não foi possível concluir a operação.");
    } finally {
      setHumanBusy(false);
    }
  };

  const recoverySnapshot=detail ? buildRecoverySnapshot(detail) : null;
  const human=detail?.humanTakeover;
  const remainingHumanSeconds=human?.windowExpiresAt
    ? Math.max(0,Math.floor((Date.parse(human.windowExpiresAt)-liveNow)/1000))
    : 0;
  const humanWindowOpen=remainingHumanSeconds>60;

  const pagination =
    list?.pagination || {
      page: 1,
      pageSize: 25,
      total: 0,
      totalPages: 1,
    };

  const totalPages =
    Math.max(
      1,
      pagination.totalPages || 1,
    );

  return (
    <section className="conversationsRoot">
      <header className="conversationsHeader">
        <div>
          <span className="conversationsEyebrow">
            OPERAÇÃO CLÍNICA
          </span>

          <h3>Conversas</h3>

          <p>
            Histórico real das conversas
            conduzidas pelo Angel. Eventos
            técnicos do processamento são
            consolidados para mostrar o que
            realmente foi dito pelo paciente
            e pela clínica.
          </p>
        </div>

        <button
          type="button"
          className="conversationsRefresh"
          onClick={() =>
            void loadConversations()
          }
          disabled={loading}
        >
          <AngelIcon
            name="refresh"
            size={16}
          />

          {loading
            ? "Atualizando..."
            : "Atualizar"}
        </button>
      </header>

      <section className="conversationsFilters">
        <label className="conversationSearch">
          Telefone
          <div>
            <AngelIcon
              name="whatsapp"
              size={17}
            />

            <input
              value={filters.phone}
              onChange={(event) =>
                setFilters(
                  (current) => ({
                    ...current,
                    phone:
                      event.target
                        .value,
                  }),
                )
              }
              placeholder="Buscar por telefone"
              onKeyDown={(event) => {
                if (
                  event.key === "Enter"
                ) {
                  applyFilters();
                }
              }}
            />
          </div>
        </label>

        <label>
          Período
          <select
            value={filters.period}
            onChange={(event) =>
              setFilters(
                (current) => ({
                  ...current,
                  period:
                    event.target
                      .value as PeriodMode,
                }),
              )
            }
          >
            <option value="1">
              Hoje
            </option>

            <option value="7">
              Últimos 7 dias
            </option>

            <option value="30">
              Últimos 30 dias
            </option>

            <option value="custom">
              Personalizado
            </option>
          </select>
        </label>

        {filters.period ===
          "custom" && (
          <>
            <label>
              Data inicial
              <input
                type="date"
                value={
                  filters.startDate
                }
                max={
                  filters.endDate ||
                  undefined
                }
                onChange={(event) =>
                  setFilters(
                    (current) => ({
                      ...current,
                      startDate:
                        event.target
                          .value,
                    }),
                  )
                }
              />
            </label>

            <label>
              Data final
              <input
                type="date"
                value={
                  filters.endDate
                }
                min={
                  filters.startDate ||
                  undefined
                }
                onChange={(event) =>
                  setFilters(
                    (current) => ({
                      ...current,
                      endDate:
                        event.target
                          .value,
                    }),
                  )
                }
              />
            </label>
          </>
        )}

        <label>
          Desfecho
          <select
            value={filters.status}
            onChange={(event) =>
              setFilters(
                (current) => ({
                  ...current,
                  status:
                    event.target
                      .value as ConversationStatus,
                }),
              )
            }
          >
            <option value="todos">
              Todos
            </option>

            <option value="agendado">
              Agendado
            </option>

            <option value="recepcao">
              Encaminhado à recepção
            </option>

            <option value="expirado">
              Expirado
            </option>

            <option value="encerrado">
              Encerrado
            </option>

            <option value="em_andamento">
              Em andamento
            </option>
          </select>
        </label>

        <label>
          Etapa alcançada
          <select
            aria-label="Etapa alcançada"
            value={filters.reachedStage}
            onChange={(event) => setFilters(current => ({
              ...current,reachedStage:event.target.value as ReachedStage,
            }))}
          >
            {(Object.keys(REACHED_STAGE_LABELS) as ReachedStage[]).map((key) => (
              <option key={key} value={key}>
                {REACHED_STAGE_LABELS[key]} ({list?.stageCounts?.[key] ?? "–"})
              </option>
            ))}
          </select>
        </label>

        <button
          type="button"
          onClick={applyFilters}
          disabled={loading}
        >
          Filtrar
        </button>
      </section>

      {error && (
        <div
          className="conversationsError"
          role="alert"
        >
          <AngelIcon
            name="alert"
            size={18}
          />
          <span>{error}</span>
        </div>
      )}

      <div className="conversationsLayout">
        <section className="conversationListPanel">
          <header>
            <strong>
              {pagination.total.toLocaleString(
                "pt-BR",
              )}{" "}
              conversas
            </strong>

            <span>
              Página {pagination.page} de{" "}
              {totalPages}
            </span>
          </header>

          {loading && !list ? (
            <div className="conversationEmpty">
              Carregando conversas...
            </div>
          ) : list?.items.length ? (
            <div className="conversationList">
              {list.items.map(
                (item) => (
                  <button
                    type="button"
                    key={`${item.clienteId || 0}:${item.sessionId}:${item.firstAt}`}
                    className={
                      selectedSessionId ===
                        item.sessionId &&
                      selectedEpisodeStartAt ===
                        item.firstAt
                        ? "conversationListItem active"
                        : "conversationListItem"
                    }
                    onClick={() =>
                      void openConversation(
                        item.sessionId,
                        item.clienteId,
                        item.firstAt,
                        item.lastAt,
                      )
                    }
                  >
                    <div className="conversationListTop">
                      <strong>
                        {formatPhone(
                          item.telefone,
                        )}
                      </strong>

                      <span
                        className={`conversationStatus status-${item.status}`}
                      >
                        {statusLabel(
                          item.status,
                        )}
                      </span>
                    </div>

                    <p>
                      {preview(item)}
                    </p>

                    <div className="conversationListMeta">
                      <span>
                        {formatDateTime(
                          item.lastAt,
                        )}
                      </span>

                      {item.clienteNome && (
                        <span>
                          {
                            item.clienteNome
                          }
                        </span>
                      )}
                      {item.reachedStage && item.reachedStage !== "restante" && (
                        <span className="conversationReachedStage">
                          {REACHED_STAGE_LABELS[item.reachedStage]}
                        </span>
                      )}
                    </div>
                  </button>
                ),
              )}
            </div>
          ) : (
            <div className="conversationEmpty">
              Nenhuma conversa encontrada
              para os filtros
              selecionados.
            </div>
          )}

          <footer className="conversationPagination">
            <button
              type="button"
              disabled={
                loading ||
                pagination.page <= 1
              }
              onClick={() => {
                setSelectedSessionId(
                  null,
                );
                setSelectedEpisodeStartAt(null);
                setSelectedEpisodeEndAt(null);
                setDetail(null);

                setPage(
                  (current) =>
                    Math.max(
                      1,
                      current - 1,
                    ),
                );
              }}
            >
              Anterior
            </button>

            <span>
              {pagination.page} /{" "}
              {totalPages}
            </span>

            <button
              type="button"
              disabled={
                loading ||
                pagination.page >=
                  totalPages
              }
              onClick={() => {
                setSelectedSessionId(
                  null,
                );
                setSelectedEpisodeStartAt(null);
                setSelectedEpisodeEndAt(null);
                setDetail(null);

                setPage(
                  (current) =>
                    Math.min(
                      totalPages,
                      current + 1,
                    ),
                );
              }}
            >
              Próxima
            </button>
          </footer>
        </section>

        <section className="conversationDetailPanel">
          {!selectedSessionId ? (
            <div className="conversationEmpty conversationSelectHint">
              <AngelIcon
                name="whatsapp"
                size={34}
              />

              <strong>
                Selecione uma conversa
              </strong>

              <span>
                O diálogo completo aparece
                aqui sem queued, processing,
                sent ou outros eventos
                técnicos repetidos.
              </span>
            </div>
          ) : detailLoading ? (
            <div className="conversationEmpty">
              Carregando conversa...
            </div>
          ) : detail ? (
            <>
              <header className="conversationDetailHeader">
                <div>
                  <span>
                    Atendimento
                  </span>

                  <strong>
                    {formatPhone(
                      detail
                        .conversation
                        .telefone,
                    )}
                  </strong>
                </div>

                <span
                  className={`conversationStatus status-${detail.conversation.status}`}
                >
                  {statusLabel(
                    detail
                      .conversation
                      .status,
                  )}
                </span>
              </header>

              <div className="conversationDetailMeta">
                <span>
                  Início:{" "}
                  {formatDateTime(
                    detail
                      .conversation
                      .firstAt,
                  )}
                </span>

                <span>
                  Última interação:{" "}
                  {formatDateTime(
                    detail
                      .conversation
                      .lastAt,
                  )}
                </span>

                {detail.conversation
                  .suppressedTechnicalDuplicates >
                  0 && (
                  <span>
                    {
                      detail
                        .conversation
                        .suppressedTechnicalDuplicates
                    }{" "}
                    repetições técnicas
                    ocultadas
                  </span>
                )}
              </div>

              {(human?.status==="available" || human?.status==="active" ||
                detail.conversation.status==="recepcao" ||
                detail.conversation.status==="expirado") && (
                <section className="conversationHumanTakeover" aria-label="Atendimento humano">
                  <div className="conversationHumanTakeoverHeader">
                    <strong>
                      {human?.flowOutcome === "expirado"
                        ? "Recuperação · Sessão expirada"
                        : "Atendimento humano · Recepção"}
                    </strong>
                    <span>{humanWindowOpen && human
                      ? "Janela de WhatsApp: "+Math.ceil(remainingHumanSeconds/60)+" min restantes"
                      : "Fora da janela de 24 horas"}</span>
                  </div>
                  {human?.operatorName && (
                    <p>Responsável: <strong>{human.operatorName}</strong></p>
                  )}
                  {human?.reason && <p>{human.reason}</p>}
                  {human?.canAssume && humanWindowOpen && (
                    <button type="button" disabled={humanBusy}
                      onClick={() => void postHumanAction("assumir")}>
                      Assumir atendimento
                    </button>
                  )}
                  {human?.ownedByMe && (
                    <>
                      <textarea value={humanText} rows={3} maxLength={1500}
                        placeholder="Escreva uma resposta ao paciente..."
                        aria-label="Mensagem para o paciente"
                        disabled={humanBusy || !human?.canSend || !humanWindowOpen || humanSendUncertain}
                        onChange={event => setHumanText(event.target.value)} />
                      <div className="conversationHumanActions">
                        <button type="button" disabled={humanBusy || !human?.canSend ||
                          !humanWindowOpen || !humanText.trim() || humanSendUncertain}
                          onClick={() => void postHumanAction("mensagens")}>Enviar mensagem</button>
                        <button type="button" disabled={humanBusy}
                          onClick={() => void postHumanAction("concluir")}>
                          Concluir atendimento
                        </button>
                      </div>
                    </>
                  )}
                  {humanSendUncertain && (
                    <p role="alert">Envio não confirmado. Confira o histórico antes de tentar novamente;
                      este texto não será reenviado automaticamente.</p>
                  )}
                  {humanNotice && <p role="status">{humanNotice}</p>}
                </section>
              )}

              {recoverySnapshot &&
                (Object.keys(recoverySnapshot.fields).some(key =>
                   ["operadora","plano","produto","especialidade","periodo","medico","horario"].includes(key)) ||
                 recoverySnapshot.issues.length > 0) && (
                <section className="conversationRecoverySnapshot" aria-label="Resumo para recuperação">
                  <strong>Contexto disponível para a recepção</strong>
                  <div className="conversationRecoveryGrid">
                    {([
                      ["operadora","Convênio informado"],
                      ["plano","Último plano registrado"],
                      ["produto","Produto registrado"],
                      ["especialidade","Especialidade"],
                      ["periodo","Período"],
                      ["medico","Profissional selecionado"],
                      ["horario","Último horário selecionado"],
                    ] as const).filter(([key]) => Boolean(recoverySnapshot.fields[key]))
                      .map(([key,label]) => (
                        <div key={key}>
                          <span>{label}</span>
                          <b>{recoverySnapshot.fields[key]}</b>
                        </div>
                      ))}
                  </div>
                  {recoverySnapshot.issues.map(issue => (
                    <p key={issue.id} className="conversationRecoveryIssue">
                      <strong>{issue.screenLabel}</strong>
                      {" · "}{issue.description} {issue.value}
                    </p>
                  ))}
                  <small>Dados registrados no Angel. Não confirmam cobertura nem agendamento.</small>
                </section>
              )}

              <div className="conversationTranscript" aria-label="Histórico operacional do atendimento">
                {buildOperationalActivity(detail).length ? (
                  buildOperationalActivity(detail).map((item) =>
                    item.kind === "message" ? (
                      <article key={item.id}
                        className={`conversationBubble ${item.message.direction === "inbound" ? "patient" : "angel"}`}>
                        <span>{item.message.senderLabel || (item.message.direction === "inbound" ? "Paciente · WhatsApp" : "Angel · WhatsApp")}</span>
                        <p>{item.message.text}</p>
                        <time>{formatDateTime(item.createdAt)}</time>
                      </article>
                    ) : (
                      <article key={item.id}
                        className={`conversationFlowActivity ${item.event.source === "historical_context"
                          ? "historical" : item.event.source === "operational_summary" ? "obstacle" : "recorded"}`}>
                        <span>{item.event.source === "historical_context" ? "Estado recuperado do Angel"
                          : item.event.source === "operational_summary" ? "Motivo identificado pelo Angel"
                          : "Resposta no formulário WhatsApp"}</span>
                        <strong>{item.event.screenLabel || "Etapa do formulário"}</strong>
                        {item.repeatCount && item.repeatCount > 1 && (
                          <small>{item.repeatCount} interações registradas nesta etapa</small>
                        )}
                        {item.event.value ? <p>{item.event.value}</p>
                          : item.event.valueStatus === "protected"
                            ? <p>Dado pessoal informado; conteúdo oculto por privacidade.</p>
                            : <p>Resposta recebida, mas o conteúdo não ficou disponível no histórico.</p>}
                        {item.event.source === "operational_summary" && (
                          <small>{item.event.description}</small>
                        )}
                        {item.event.source === "historical_context" && (
                          <small>Histórico reconstruído de dados salvos; não é mensagem literal.</small>
                        )}
                        <time>{formatDateTime(item.createdAt)}</time>
                      </article>
                    )
                  )
                ) : (
                  <div className="conversationEmpty">Não há mensagens ou informações recuperáveis deste atendimento.</div>
                )}
              </div>

              {detail.flowTimeline && (
                <details className="conversationFlowTimeline" aria-label="Jornada técnica do formulário WhatsApp">
                  <summary className="conversationFlowTimelineHeader">
                    <strong>Jornada do Flow</strong>
                    <span>{detail.flowTimeline.events.length} eventos registrados</span>
                  </summary>
                  <p className="conversationFlowTimelineNote">{detail.flowTimeline.provenance}</p>
                  {detail.flowTimeline.truncated && (
                    <p className="conversationFlowTimelineWarning">
                      Histórico limitado: os eventos restantes não foram carregados.
                    </p>
                  )}
                  <ol className="conversationFlowTimelineList">
                    {detail.flowTimeline.events.map((event) => (
                      <li key={event.id}>
                        <time>{formatDateTime(event.createdAt)}</time>
                        <div>
                          <strong>{event.screenLabel || "Fluxo de atendimento"}</strong>
                          <p>{event.description}</p>
                        </div>
                      </li>
                    ))}
                  </ol>
                  {!detail.flowTimeline.events.length && (
                    <p className="conversationFlowTimelineNote">Sem eventos gravados para este episódio.</p>
                  )}
                </details>
              )}

              {Array.isArray(
                detail.logs,
              ) && (
                <details className="conversationTechnical">
                  <summary>
                    Detalhes técnicos
                  </summary>

                  <p>
                    JSON técnico disponível
                    somente para administração.
                  </p>

                  <pre>
                    {JSON.stringify(
                      detail.logs,
                      null,
                      2,
                    )}
                  </pre>
                </details>
              )}
            </>
          ) : (
            <div className="conversationEmpty">
              Não foi possível carregar a
              conversa.
            </div>
          )}
        </section>
      </div>
    </section>
  );
}

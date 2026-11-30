// ==UserScript==
// @name         CRM Helper
// @namespace    crm-helper
// @version      1.0.3
// @description  CRM Helper widget for crmbet.com
// @match        https://crmbet.com/*
// @match        http://crmbet.com/*
// @grant        none
// @run-at       document-idle
// @icon         https://www.google.com/s2/favicons?sz=64&domain=crmbet.com
// ==/UserScript==

/**
 * CRM Helper — Tampermonkey / page inject script (single file).
 * Entry: App.init("element-id") — toggle button mounts into that element.
 */

(() => {
  "use strict";
  
  const VERSION = "1.0.1"
  // ─── Config (edit mount selector for tests / CRM sidebar) ───────────────────
  const CHS_MOUNT_SELECTOR = ".mui-11lx99l"; // class on CRM sidebar buttons container
  const CHS_API_URL = "https://crmbet.com/new/api/graphql";
  const CHS_STORAGE_KEY = "chs.v1";
  const AFF_PREVIEW_COUNT = 10;
  const PART_INDEXES = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

  /** CRM segment.status → label (unknown codes fall back to number) */
  const SEGMENT_STATUS_LABELS = {
    1: "Ожидает расчёта",
    2: "Расчёт",
    3: "Активный",
    4: "Неизвестный статус",
    5: "Удалён",
  };

  const formatSegmentStatus = (status) => {
    if (status == null || status === "") return "—";
    const key = Number(status);
    const label = SEGMENT_STATUS_LABELS[key];
    return label ? `${label} (${key})` : String(status);
  };

  const DEFAULT_CREATE_META = {
    operatorGroupIds: [276],
    referralIds: [1],
    daysOfWeek: [],
    periodCalculationType: 1,
    excludedStaticSegmentIds: [],
  };

  // ─── Utils ──────────────────────────────────────────────────────────────────
  const escapeHtml = (value) =>
    String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  /** Unique string ids — Set under the hood (order of first occurrence kept). */
  const uniqIds = (ids) => [
    ...new Set((ids || []).map(String).filter(Boolean)),
  ];

  const parseAffIds = (raw) => {
    if (!raw) return [];
    const matches = String(raw).match(/\d+/g);
    return matches ? uniqIds(matches) : [];
  };

  const mergeUnique = (existing, incoming) => {
    const before = (existing || []).length;
    const merged = uniqIds([...(existing || []), ...(incoming || [])]);
    return {
      list: merged,
      added: merged.length - before,
      skipped: Math.max(0, (incoming || []).length - (merged.length - before)),
      total: merged.length,
    };
  };

  const countBadge = (n, label) =>
    `<span class="chs-count" title="${escapeHtml(label)}"><b>${n}</b> ${escapeHtml(label)}</span>`;

  const uuid = () =>
    crypto.randomUUID
      ? crypto.randomUUID()
      : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
          const r = (Math.random() * 16) | 0;
          const v = c === "x" ? r : (r & 0x3) | 0x8;
          return v.toString(16);
        });

  const defaultFirstExecutionDate = () => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + 7);
    d.setUTCHours(0, 0, 0, 0);
    return Math.floor(d.getTime() / 1000);
  };

  const copyText = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  };

  const stripTypename = (value) => {
    if (Array.isArray(value)) return value.map(stripTypename);
    if (value && typeof value === "object") {
      const out = {};
      for (const [k, v] of Object.entries(value)) {
        if (k === "__typename") continue;
        out[k] = stripTypename(v);
      }
      return out;
    }
    return value;
  };

  const countryLabel = (c) => `${c.name} (${c.alpha2})`;

  // ─── Store ──────────────────────────────────────────────────────────────────
  class CHSStore {
    constructor(key = CHS_STORAGE_KEY) {
      this.key = key;
      this.listeners = new Set();
      this.state = this.load();
    }

    defaultState() {
      return {
        profile: { name: "", login: "", reddyId: "" },
        countries: [],
        geoBags: {},
      };
    }

    load() {
      try {
        const raw = localStorage.getItem(this.key);
        if (!raw) return this.defaultState();
        const parsed = { ...this.defaultState(), ...JSON.parse(raw) };
        const bags = {};
        for (const [geoId, bag] of Object.entries(parsed.geoBags || {})) {
          bags[geoId] = {
            affIds: uniqIds(bag?.affIds),
            segmentIds: uniqIds(bag?.segmentIds),
          };
        }
        parsed.geoBags = bags;
        return parsed;
      } catch {
        return this.defaultState();
      }
    }

    save() {
      localStorage.setItem(this.key, JSON.stringify(this.state));
      this.listeners.forEach((fn) => fn(this.state));
    }

    subscribe(fn) {
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    }

    setProfile(profile) {
      this.state.profile = profile;
      this.save();
    }

    setCountries(countries) {
      this.state.countries = countries;
      this.save();
    }

    getCountry(id) {
      return this.state.countries.find((c) => String(c.id) === String(id));
    }

    listGeoBagIds() {
      return Object.keys(this.state.geoBags);
    }

    getBag(geoId) {
      return this.state.geoBags[String(geoId)] || null;
    }

    addGeo(geoId) {
      const id = String(geoId);
      if (!id || this.state.geoBags[id]) return false;
      this.state.geoBags[id] = { affIds: [], segmentIds: [] };
      this.save();
      return true;
    }

    removeGeo(geoId) {
      delete this.state.geoBags[String(geoId)];
      this.save();
    }

    addAffIds(geoId, ids) {
      const bag = this.state.geoBags[String(geoId)];
      if (!bag) return { added: 0, skipped: 0, total: 0 };
      const result = mergeUnique(bag.affIds, ids);
      bag.affIds = result.list;
      this.save();
      return result;
    }

    removeAffId(geoId, affId) {
      const bag = this.state.geoBags[String(geoId)];
      if (!bag) return;
      bag.affIds = bag.affIds.filter((x) => x !== String(affId));
      this.save();
    }

    clearAffIds(geoId) {
      const bag = this.state.geoBags[String(geoId)];
      if (!bag) return;
      bag.affIds = [];
      this.save();
    }

    addSegmentIds(geoId, ids) {
      const bag = this.state.geoBags[String(geoId)];
      if (!bag) return { added: 0, skipped: 0, total: 0 };
      const result = mergeUnique(bag.segmentIds, ids);
      bag.segmentIds = result.list;
      this.save();
      return result;
    }

    removeSegmentId(geoId, segmentId) {
      const bag = this.state.geoBags[String(geoId)];
      if (!bag) return;
      bag.segmentIds = bag.segmentIds.filter((x) => x !== String(segmentId));
      this.save();
    }

    clearSegmentIds(geoId) {
      const bag = this.state.geoBags[String(geoId)];
      if (!bag) return;
      bag.segmentIds = [];
      this.save();
    }
  }

  // ─── HTTP / GraphQL ─────────────────────────────────────────────────────────
  class CHSHttpService {
    constructor(apiUrl = CHS_API_URL) {
      this.apiURL = apiUrl;
    }

    async request(body, { operationName } = {}) {
      const headers = {
        accept: "*/*",
        "content-type": "application/json",
        "x-request-id": uuid(),
      };
      if (operationName) {
        headers["x-idempotency-key"] = `${uuid()}_${operationName}`;
      }

      const response = await fetch(this.apiURL, {
        headers,
        body: JSON.stringify(body),
        method: "POST",
        mode: "cors",
        credentials: "include",
      });

      let json = null;
      try {
        json = await response.json();
      } catch {
        json = null;
      }

      if (!response.ok) {
        const err = new Error(`HTTP ${response.status}`);
        err.payload = {
          request: body,
          response: json,
          status: response.status,
        };
        throw err;
      }

      return { json, request: body };
    }
  }

  class CHSGraphService {
    constructor(HttpService) {
      this.http = new HttpService();
      this.operations = {
        createSegment: {
          name: "CreateDynamicSegmentV2",
          hash: "3089049c209d665f1fe559ba2702192714f93ab05a41a54b2e88cda765ae3f08",
          query:
            "mutation CreateDynamicSegmentV2($body: CrmQueryApiModelArgs, $daysOfWeek: [Float!], $description: String, $firstExecutionDate: Int, $name: String, $operatorGroupIds: [Float!], $excludedStaticSegmentIds: [Float!], $periodCalculationType: Float, $referralIds: [Float!]) {\n  crmUserAnalyticsV2CreateSegment(\n    body: $body\n    daysOfWeek: $daysOfWeek\n    description: $description\n    firstExecutionDate: $firstExecutionDate\n    name: $name\n    operatorGroupIds: $operatorGroupIds\n    excludedStaticSegmentIds: $excludedStaticSegmentIds\n    periodCalculationType: $periodCalculationType\n    referralIds: $referralIds\n  ) {\n    id\n    __typename\n  }\n}",
        },
        updateSegment: {
          name: "UpdateDynamicSegmentV2",
          hash: "8bf05744195a1a32d9ee61955cf697535785e46f31d5710bad6be994e8bedcf0",
          query:
            "mutation UpdateDynamicSegmentV2($body: CrmQueryApiModelArgs, $daysOfWeek: [Float!], $description: String, $firstExecutionDate: Int, $id: Float, $name: String, $operatorGroupIds: [Float!], $excludedStaticSegmentIds: [Float!], $periodCalculationType: Float, $referralIds: [Float!]) {\n  crmUserAnalyticsV2UpdateSegment(\n    body: $body\n    daysOfWeek: $daysOfWeek\n    description: $description\n    firstExecutionDate: $firstExecutionDate\n    id: $id\n    name: $name\n    operatorGroupIds: $operatorGroupIds\n    excludedStaticSegmentIds: $excludedStaticSegmentIds\n    periodCalculationType: $periodCalculationType\n    referralIds: $referralIds\n  ) {\n    msg\n    __typename\n  }\n}",
        },
        getSegment: {
          name: "GetDynamicSegmentInfoV2",
          hash: "e313a837e5506dc8333d6fd57fa7cfc5a87439a8d53b5409ad30d31329739623",
        },
        getCountries: {
          name: "GetCountries",
          hash: "d45b5017b6d053eb4e47cd27e8bd5ad0bf3109bbb51a774670128e0f0239a4ba",
        },
        getOperator: {
          name: "OperatorGetOperatorInfo",
          hash: "9a805102815657d07b10fd09de8e02197dbd159cf8f6b9ef5f83005590d9e1eb",
        },
      };
    }

    isPersistedQueryMissing(json) {
      const errors = json?.errors;
      if (!Array.isArray(errors)) return false;
      return errors.some((e) => {
        const code = e?.extensions?.code || e?.extensions?.exception?.code;
        const msg = String(e?.message || "");
        return (
          code === "PERSISTED_QUERY_NOT_FOUND" ||
          /persisted.?query.?not.?found/i.test(msg)
        );
      });
    }

    buildPayload(op, variables, withQuery) {
      const payload = {
        operationName: op.name,
        variables: variables ?? {},
        extensions: {
          persistedQuery: { version: 1, sha256Hash: op.hash },
        },
      };
      if (withQuery && op.query) payload.query = op.query;
      return payload;
    }

    async execute(opKey, variables = {}) {
      const op = this.operations[opKey];
      if (!op) throw new Error(`Unknown operation: ${opKey}`);

      const first = this.buildPayload(op, variables, false);
      let result;
      try {
        result = await this.http.request(first, { operationName: op.name });
      } catch (err) {
        throw err;
      }

      if (this.isPersistedQueryMissing(result.json) && op.query) {
        const second = this.buildPayload(op, variables, true);
        result = await this.http.request(second, { operationName: op.name });
      }

      if (result.json?.errors?.length) {
        const err = new Error(
          result.json.errors[0]?.message || "GraphQL error",
        );
        err.payload = {
          request: result.request,
          response: result.json,
        };
        throw err;
      }

      return result.json;
    }

    async getOperator() {
      const json = await this.execute("getOperator", {});
      const op = json?.data?.crmOperatorGetOperatorInfo?.operator;
      if (!op) {
        const err = new Error("Пустой ответ OperatorGetOperatorInfo");
        err.payload = { response: json };
        throw err;
      }
      return {
        id: op.id,
        name: op.name || `${op.firstName || ""} ${op.lastName || ""}`.trim(),
        login: String(op.login || ""),
        reddyId: String(op.reddy || ""),
        raw: op,
      };
    }

    async getCountries() {
      const json = await this.execute("getCountries", {
        onlyAvailableForOperator: true,
      });
      return json?.data?.crmCommonGetCountries?.items || [];
    }

    async getSegment(id) {
      const json = await this.execute("getSegment", { id: Number(id) });
      const segment = json?.data?.crmUserAnalyticsV2GetSegmentInfo?.segment;
      if (!segment) {
        const err = new Error(`Сегмент ${id} не найден`);
        err.payload = { response: json };
        throw err;
      }
      return segment;
    }

    async createSegment(variables) {
      const json = await this.execute("createSegment", variables);
      return json?.data?.crmUserAnalyticsV2CreateSegment;
    }

    async updateSegment(variables) {
      const json = await this.execute("updateSegment", variables);
      return json?.data?.crmUserAnalyticsV2UpdateSegment;
    }
  }

  // ─── Segment helpers ────────────────────────────────────────────────────────
  const buildCreatePart = (geoId, affIds, indexLetter) => ({
    index: indexLetter,
    nodes: [
      {
        operator: 6,
        table: "web_bet_users_info",
        column: "idCountry",
        values: [String(geoId)],
      },
      {
        operator: 6,
        table: "web_bet_users_info",
        column: "partner",
        values: uniqIds(affIds),
      },
    ],
  });

  const extractEditableGroups = (segment) => {
    const parts = segment?.body?.parts || [];
    return parts.map((part, i) => {
      const nodes = part.nodes || [];
      const geoNode = nodes.find((n) => n.column === "idCountry");
      const partnerNode = nodes.find((n) => n.column === "partner");
      return {
        key: `${part.index || i}-${i}`,
        index: part.index || PART_INDEXES[i] || String(i),
        geoId: geoNode?.values?.[0] ? String(geoNode.values[0]) : "",
        affIds: partnerNode?.values ? uniqIds(partnerNode.values) : [],
        hasPartner: Boolean(partnerNode),
        hasGeo: Boolean(geoNode),
      };
    });
  };

  const segmentToUpdateVariables = (segment, bodyOverride) => {
    const body = stripTypename(bodyOverride || segment.body);
    if (body && "limit" in body) delete body.limit;
    if (body && "sort" in body) delete body.sort;

    return {
      body,
      name: segment.name,
      description: segment.description || "",
      operatorGroupIds: (segment.operatorGroups || []).map((g) => g.id),
      referralIds: (segment.referrals || []).map((r) => r.id),
      daysOfWeek: segment.daysOfWeek || [],
      periodCalculationType: segment.periodCalculationType ?? 1,
      firstExecutionDate: segment.firstExecutionDate,
      excludedStaticSegmentIds: (segment.excludedStaticSegments || []).map(
        (s) => s.id ?? s,
      ),
      id: segment.id,
    };
  };

  const replacePartnerInBody = (body, newAffIds) => {
    const cloned = stripTypename(body);
    const parts = cloned?.parts || [];
    let replaced = 0;
    let missing = 0;

    for (const part of parts) {
      const nodes = part.nodes || [];
      const partner = nodes.find((n) => n.column === "partner");
      if (!partner) {
        missing += 1;
        continue;
      }
      partner.values = uniqIds(newAffIds);
      replaced += 1;
    }

    return { body: cloned, replaced, missing, partsCount: parts.length };
  };

  // ─── UI snippets ────────────────────────────────────────────────────────────
  const ICONS = {
    close: `<svg viewBox="0 0 16 16" width="18" height="18" fill="none"><path fill-rule="evenodd" clip-rule="evenodd" d="M4.53033 3.46967C4.23744 3.17678 3.76256 3.17678 3.46967 3.46967C3.17678 3.76256 3.17678 4.23744 3.46967 4.53033L6.93934 8L3.46967 11.4697C3.17678 11.7626 3.17678 12.2374 3.46967 12.5303C3.76256 12.8232 4.23744 12.8232 4.53033 12.5303L8 9.06066L11.4697 12.5303C11.7626 12.8232 12.2374 12.8232 12.5303 12.5303C12.8232 12.2374 12.8232 11.7626 12.5303 11.4697L9.06066 8L12.5303 4.53033C12.8232 4.23744 12.8232 3.76256 12.5303 3.46967C12.2374 3.17678 11.7626 3.17678 11.4697 3.46967L8 6.93934L4.53033 3.46967Z" fill="currentColor"/></svg>`,
    refresh: `<svg viewBox="0 0 16 16" width="16" height="16" fill="none"><path fill-rule="evenodd" clip-rule="evenodd" d="M2.75 2C2.75 1.58579 2.41421 1.25 2 1.25C1.58579 1.25 1.25 1.58579 1.25 2V6C1.25 6.41421 1.58579 6.75 2 6.75H2.32399C2.33564 6.75027 2.34727 6.75027 2.35887 6.75H6C6.41421 6.75 6.75 6.41421 6.75 6C6.75 5.58579 6.41421 5.25 6 5.25H3.5268C4.45135 3.74941 6.10963 2.75 8.00002 2.75C10.8995 2.75 13.25 5.1005 13.25 8C13.25 10.8995 10.8995 13.25 8.00002 13.25C5.71531 13.25 3.76963 11.7902 3.04856 9.75006C2.91053 9.35953 2.48203 9.15484 2.0915 9.29287C1.70096 9.43091 1.49627 9.8594 1.6343 10.2499C2.56058 12.8706 5.05986 14.75 8.00002 14.75C11.7279 14.75 14.75 11.7279 14.75 8C14.75 4.27208 11.7279 1.25 8.00002 1.25C5.87883 1.25 3.98711 2.22822 2.75 3.75727V2Z" fill="currentColor"/></svg>`,
    back: `<svg viewBox="0 0 640 640" width="16" height="16"><path d="M73.4 297.4C60.9 309.9 60.9 330.2 73.4 342.7L233.4 502.7C245.9 515.2 266.2 515.2 278.7 502.7C291.2 490.2 291.2 469.9 278.7 457.4L173.3 352L544 352C561.7 352 576 337.7 576 320C576 302.3 561.7 288 544 288L173.3 288L278.7 182.6C291.2 170.1 291.2 149.8 278.7 137.3C266.2 124.8 245.9 124.8 233.4 137.3L73.4 297.3z" fill="currentColor"/></svg>`,
    chevron: `<svg viewBox="0 0 24 24" width="20" height="20"><path fill-rule="evenodd" clip-rule="evenodd" d="M10.5303 5.46967C10.2374 5.17678 9.76256 5.17678 9.46967 5.46967C9.17678 5.76256 9.17678 6.23744 9.46967 6.53033L14.9393 12L9.46967 17.4697C9.17678 17.7626 9.17678 18.2374 9.46967 18.5303C9.76256 18.8232 10.2374 18.8232 10.5303 18.5303L16.5303 12.5303C16.8232 12.2374 16.8232 11.7626 16.5303 11.4697L10.5303 5.46967Z" fill="currentColor"/></svg>`,
    plus: `<svg viewBox="0 0 640 640" width="18" height="18"><path d="M352 128C352 110.3 337.7 96 320 96C302.3 96 288 110.3 288 128L288 288L128 288C110.3 288 96 302.3 96 320C96 337.7 110.3 352 128 352L288 352L288 512C288 529.7 302.3 544 320 544C337.7 544 352 529.7 352 512L352 352L512 352C529.7 352 544 337.7 544 320C544 302.3 529.7 288 512 288L352 288L352 128z" fill="currentColor"/></svg>`,
    storage: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none"><path d="M4 7a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v1H4V7zm0 3h16v7a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-7zm3 3.5a1 1 0 1 0 0 2h4a1 1 0 1 0 0-2H7z" fill="currentColor"/></svg>`,
  };

  const renderErrorBlock = (errorState) => {
    if (!errorState) return "";
    const detail = escapeHtml(
      JSON.stringify(
        errorState.payload || { message: errorState.message },
        null,
        2,
      ),
    );
    return `
      <div class="chs-error" data-chs="error-block">
        <div class="chs-error__head">
          <div class="chs-error__title">Ошибка запроса</div>
          <button type="button" class="chs-button chs-button_light" data-chs="error-toggle">
            ${errorState.expanded ? "Свернуть" : "Развернуть"}
          </button>
        </div>
        <p class="chs-error__msg">${escapeHtml(errorState.message || "Неизвестная ошибка")}</p>
        <pre class="chs-error__body ${errorState.expanded ? "" : "hidden"}">${detail}</pre>
      </div>
    `;
  };

  const renderMessage = (type, text) => {
    if (!text) return "";
    const cls =
      type === "error"
        ? "chs-message-card_warn"
        : type === "success"
          ? "chs-message-card_success"
          : "chs-message-card_info";
    return `<div class="chs-message-card ${cls}"><p class="chs-message-card__text">${text}</p></div>`;
  };

  const renderAffPreview = (
    affIds,
    { expanded = false, editable = false, groupKey = "" } = {},
  ) => {
    const list = uniqIds(affIds);
    const shown = expanded ? list : list.slice(0, AFF_PREVIEW_COUNT);
    const rest = Math.max(0, list.length - AFF_PREVIEW_COUNT);
    const items = shown
      .map((id) => {
        const removeBtn = editable
          ? `<button type="button" class="chs-chip__remove" data-chs="aff-remove" data-group="${escapeHtml(groupKey)}" data-id="${escapeHtml(id)}" title="Удалить">×</button>`
          : "";
        return `<span class="chs-chip">${escapeHtml(id)}${removeBtn}</span>`;
      })
      .join("");

    return `
      <div class="chs-aff-preview">
        <div class="chs-aff-preview__meta">
          ${countBadge(list.length, "aff id")}
          ${
            list.length > AFF_PREVIEW_COUNT
              ? `<button type="button" class="chs-button chs-button_light" data-chs="aff-expand" data-group="${escapeHtml(groupKey)}">${
                  expanded ? "Свернуть" : `Ещё ${rest}`
                }</button>`
              : ""
          }
        </div>
        <div class="chs-aff-preview__list">${items || `<span class="chs-muted">пусто</span>`}</div>
      </div>
    `;
  };

  const mergeFlash = (kind, result) => {
    if (!result) return `Нет данных для ${kind}`;
    const dup =
      result.skipped > 0 ? `, дублей пропущено: ${result.skipped}` : "";
    return `${kind}: +${result.added}${dup}. Всего: ${result.total}`;
  };

  const renderCountryOptions = (countries, selected = "") =>
    [
      `<option value="">Выберите ГЕО</option>`,
      ...countries.map(
        (c) =>
          `<option value="${c.id}" ${String(c.id) === String(selected) ? "selected" : ""}>${escapeHtml(countryLabel(c))}</option>`,
      ),
    ].join("");

  // ─── Features ───────────────────────────────────────────────────────────────
  class Feature {
    constructor({ id, title, group }) {
      this.id = id;
      this.title = title;
      this.group = group;
      this.error = null;
      this.flash = null;
      this.loading = false;
      this.ctx = null;
    }

    setContext(ctx) {
      this.ctx = ctx;
    }

    rerender() {
      this.ctx?.widget?.rerender?.();
    }

    setError(err) {
      this.error = {
        message: err?.message || String(err),
        payload: err?.payload || null,
        expanded: false,
      };
      this.rerender();
    }

    clearError() {
      this.error = null;
    }

    setFlash(type, text) {
      this.flash = { type, text };
    }

    onMount() {}
    onUnmount() {}
    render() {
      return "";
    }
    handleEvent() {
      return false;
    }
  }

  class MenuFeature extends Feature {
    constructor() {
      super({ id: "menu", title: "Меню", group: null });
    }

    render() {
      const { store, features } = this.ctx;
      const { name, login, reddyId } = store.state.profile;
      const byGroup = {};
      features
        .filter((f) => f.group)
        .forEach((f) => {
          byGroup[f.group] = byGroup[f.group] || [];
          byGroup[f.group].push(f);
        });

      const groupsHtml = Object.entries(byGroup)
        .map(
          ([group, items]) => `
          <div class="chs-nav-group">
            <h4 class="chs-page__subtitle">${escapeHtml(group)}</h4>
            ${items
              .map(
                (f) => `
              <button type="button" class="chs-page__link-button chs-button chs-button_light" data-chs="nav" data-page="${f.id}">
                <p class="chs-page__link-button-text">${escapeHtml(f.title)}</p>
                ${ICONS.chevron}
              </button>`,
              )
              .join("")}
          </div>`,
        )
        .join("");

      return `
        <div class="chs-page chs-page-welcome chs-fade">
          <div class="chs-message-card chs-message-card_info chs-page__profile">
            <p class="chs-page__profile-text">
              Привет, <b>${escapeHtml(name || "—")}!</b><br />
              Логин: <b>${escapeHtml(login || "—")}</b><br />
              Reddy: <b>${escapeHtml(reddyId || "—")}</b>
            </p>
          </div>
          ${renderErrorBlock(this.error)}
          <div class="chs-page__pages-list">
            <h4 class="chs-page__page-name">Список команд</h4>
            ${groupsHtml || `<p class="chs-muted">Нет доступных страниц</p>`}
          </div>
        </div>
      `;
    }

    handleEvent(e) {
      const nav = e.target.closest("[data-chs='nav']");
      if (nav) {
        this.ctx.widget.openPage(nav.dataset.page);
        return true;
      }
      return false;
    }
  }

  class StorageFeature extends Feature {
    constructor() {
      super({ id: "storage", title: "Хранилище", group: null });
      this.selectedGeo = "";
      this.draftAff = "";
      this.draftSegments = "";
      this.addGeoValue = "";
      this.expandedAff = false;
    }

    render() {
      const { store } = this.ctx;
      const geoIds = store.listGeoBagIds();
      const countries = store.state.countries;
      const bag = this.selectedGeo ? store.getBag(this.selectedGeo) : null;
      const selectedCountry = store.getCountry(this.selectedGeo);

      const geoList = geoIds
        .map((id) => {
          const c = store.getCountry(id);
          const label = c ? countryLabel(c) : `GEO ${id}`;
          const active =
            String(id) === String(this.selectedGeo) ? "is-active" : "";
          return `
            <button type="button" class="chs-geo-item ${active}" data-chs="select-geo" data-id="${escapeHtml(id)}">
              <span>${escapeHtml(label)}</span>
              <span class="chs-geo-item__counts">${countBadge(store.getBag(id).affIds.length, "aff")} ${countBadge(store.getBag(id).segmentIds.length, "seg")}</span>
            </button>`;
        })
        .join("");

      const unusedCountries = countries.filter((c) => !store.getBag(c.id));

      const detail = bag
        ? `
        <div class="chs-storage-detail">
          <div class="chs-storage-detail__head">
            <h4 class="chs-page__subtitle">${escapeHtml(selectedCountry ? countryLabel(selectedCountry) : this.selectedGeo)}</h4>
            <button type="button" class="chs-button chs-button_red" data-chs="remove-geo">Удалить гео</button>
          </div>

          <div class="chs-section">
            <div class="chs-section__head">
              <div class="chs-row">
                <span class="chs-section__title">Aff ID</span>
                ${countBadge(bag.affIds.length, "в списке")}
              </div>
              <div class="chs-row">
                <button type="button" class="chs-button chs-button_light" data-chs="copy-aff">Копировать</button>
                <button type="button" class="chs-button chs-button_light" data-chs="clear-aff">Очистить</button>
              </div>
            </div>
            <div class="chs-row">
              <textarea class="chs-textarea" data-chs="draft-aff" placeholder="123 456,789;1011">${escapeHtml(this.draftAff)}</textarea>
              <button type="button" class="chs-button" data-chs="add-aff">Добавить</button>
            </div>
            ${renderAffPreview(bag.affIds, {
              expanded: this.expandedAff,
              editable: true,
              groupKey: "storage",
            })}
          </div>

          <div class="chs-section">
            <div class="chs-section__head">
              <div class="chs-row">
                <span class="chs-section__title">Segment ID</span>
                ${countBadge(bag.segmentIds.length, "в списке")}
              </div>
              <div class="chs-row">
                <button type="button" class="chs-button chs-button_light" data-chs="copy-seg">Копировать</button>
                <button type="button" class="chs-button chs-button_light" data-chs="clear-seg">Очистить</button>
              </div>
            </div>
            <div class="chs-row">
              <textarea class="chs-textarea" data-chs="draft-seg" placeholder="4036 388">${escapeHtml(this.draftSegments)}</textarea>
              <button type="button" class="chs-button" data-chs="add-seg">Добавить</button>
            </div>
            <div class="chs-id-list">
              ${
                bag.segmentIds.length
                  ? bag.segmentIds
                      .map(
                        (id) => `
                    <div class="chs-id-row">
                      <span>${escapeHtml(id)}</span>
                      <button type="button" class="chs-button chs-button_light" data-chs="remove-seg" data-id="${escapeHtml(id)}">Удалить</button>
                    </div>`,
                      )
                      .join("")
                  : `<span class="chs-muted">пусто</span>`
              }
            </div>
          </div>
        </div>`
        : `<p class="chs-muted">Выберите гео слева</p>`;

      return `
        <div class="chs-page chs-fade">
          ${renderMessage(this.flash?.type, this.flash?.text)}
          ${renderErrorBlock(this.error)}
          <div class="chs-storage">
            <div class="chs-storage__sidebar">
              <div class="chs-row">
                <select class="chs-select" data-chs="add-geo-select">
                  <option value="">Добавить гео…</option>
                  ${unusedCountries
                    .map(
                      (c) =>
                        `<option value="${c.id}">${escapeHtml(countryLabel(c))}</option>`,
                    )
                    .join("")}
                </select>
                <button type="button" class="chs-button" data-chs="add-geo">${ICONS.plus}</button>
              </div>
              <div class="chs-geo-list">${geoList || `<p class="chs-muted">Пока нет гео</p>`}</div>
            </div>
            <div class="chs-storage__main">${detail}</div>
          </div>
        </div>
      `;
    }

    async handleEvent(e) {
      const { store } = this.ctx;
      const t = e.target.closest("[data-chs]");
      if (!t) return false;
      const action = t.dataset.chs;

      if (action === "select-geo") {
        this.selectedGeo = t.dataset.id;
        this.expandedAff = false;
        this.flash = null;
        this.rerender();
        return true;
      }
      if (action === "add-geo-select") return true;
      if (action === "add-geo") {
        const select = this.ctx.widget.contentEl.querySelector(
          "[data-chs='add-geo-select']",
        );
        const id = select?.value;
        if (!id) return true;
        if (!store.addGeo(id)) {
          this.setFlash("error", "Это гео уже добавлено");
        } else {
          this.selectedGeo = String(id);
          this.setFlash("success", "Гео добавлено");
        }
        this.rerender();
        return true;
      }
      if (action === "remove-geo" && this.selectedGeo) {
        store.removeGeo(this.selectedGeo);
        this.selectedGeo = "";
        this.setFlash("success", "Гео удалено");
        this.rerender();
        return true;
      }
      if (action === "draft-aff") {
        if (e.type === "input") this.draftAff = t.value;
        return true;
      }
      if (action === "draft-seg") {
        if (e.type === "input") this.draftSegments = t.value;
        return true;
      }
      if (action === "add-aff" && this.selectedGeo) {
        const ta = this.ctx.widget.contentEl.querySelector(
          "[data-chs='draft-aff']",
        );
        const ids = parseAffIds(ta?.value ?? this.draftAff);
        const result = store.addAffIds(this.selectedGeo, ids);
        this.draftAff = "";
        this.setFlash("success", mergeFlash("Aff id", result));
        this.rerender();
        return true;
      }
      if (action === "clear-aff" && this.selectedGeo) {
        store.clearAffIds(this.selectedGeo);
        this.rerender();
        return true;
      }
      if (action === "copy-aff" && this.selectedGeo) {
        const bag = store.getBag(this.selectedGeo);
        await copyText((bag?.affIds || []).join(" "));
        this.setFlash("success", "Aff ID скопированы");
        this.rerender();
        return true;
      }
      if (action === "aff-remove" && this.selectedGeo) {
        store.removeAffId(this.selectedGeo, t.dataset.id);
        this.rerender();
        return true;
      }
      if (action === "aff-expand") {
        this.expandedAff = !this.expandedAff;
        this.rerender();
        return true;
      }
      if (action === "add-seg" && this.selectedGeo) {
        const ta = this.ctx.widget.contentEl.querySelector(
          "[data-chs='draft-seg']",
        );
        const ids = parseAffIds(ta?.value ?? this.draftSegments);
        const result = store.addSegmentIds(this.selectedGeo, ids);
        this.draftSegments = "";
        this.setFlash("success", mergeFlash("Segment id", result));
        this.rerender();
        return true;
      }
      if (action === "remove-seg" && this.selectedGeo) {
        store.removeSegmentId(this.selectedGeo, t.dataset.id);
        this.rerender();
        return true;
      }
      if (action === "clear-seg" && this.selectedGeo) {
        store.clearSegmentIds(this.selectedGeo);
        this.rerender();
        return true;
      }
      if (action === "copy-seg" && this.selectedGeo) {
        const bag = store.getBag(this.selectedGeo);
        await copyText((bag?.segmentIds || []).join(" "));
        this.setFlash("success", "Segment ID скопированы");
        this.rerender();
        return true;
      }
      return false;
    }
  }

  class SegmentGroupEditor {
    constructor({ countries, fromStorageAffIds = [] }) {
      this.countries = countries;
      this.fromStorageAffIds = fromStorageAffIds;
      this.groups = [];
      this.expanded = {};
      this.nextKey = 1;
      this.addGroup();
    }

    addGroup(seed = {}) {
      const key = String(this.nextKey++);
      this.groups.push({
        key,
        geoId: seed.geoId || "",
        affIds: uniqIds(seed.affIds),
        draft: "",
      });
      return key;
    }

    removeGroup(key) {
      this.groups = this.groups.filter((g) => g.key !== key);
      delete this.expanded[key];
    }

    getGroup(key) {
      return this.groups.find((g) => g.key === key);
    }

    filledGroups() {
      return this.groups.filter((g) => g.geoId && g.affIds.length);
    }

    render({ allowRemove = true } = {}) {
      return `
        <div class="chs-page__segment-group-list" data-chs="group-list">
          ${this.groups
            .map((g, index) => {
              const canRemove = allowRemove && this.groups.length > 1;
              return `
              <div class="chs-page__segment-group" data-group="${g.key}">
                <div class="chs-page__segment-group-head">
                  <h4 class="chs-page__segment-group-title chs-page__subtitle">Группа ${index + 1}</h4>
                  ${
                    canRemove
                      ? `<button type="button" class="chs-button chs-button_light" data-chs="remove-group" data-group="${g.key}" title="Удалить группу">${ICONS.close}</button>`
                      : ""
                  }
                </div>
                <select class="chs-select" data-chs="group-geo" data-group="${g.key}">
                  ${renderCountryOptions(this.countries, g.geoId)}
                </select>
                <div class="chs-page__affiliate-id-group">
                  <input class="chs-input" data-chs="group-draft" data-group="${g.key}" placeholder="Aff id (пробел / , / ; / перенос)" value="${escapeHtml(g.draft)}" />
                  <button type="button" class="chs-button" data-chs="group-add-aff" data-group="${g.key}">Добавить</button>
                  <button type="button" class="chs-button chs-button_light" data-chs="group-from-storage" data-group="${g.key}" title="Подставить aff id из storage для выбранного гео">Из storage</button>
                  <button type="button" class="chs-button chs-button_light" data-chs="group-clear-aff" data-group="${g.key}" title="Очистить список aff id" ${g.affIds.length ? "" : "disabled"}>Очистить</button>
                </div>
                ${renderAffPreview(g.affIds, {
                  expanded: !!this.expanded[g.key],
                  editable: true,
                  groupKey: g.key,
                })}
              </div>`;
            })
            .join("")}
        </div>
        <button type="button" class="chs-page__add-group-button chs-button chs-button_light" data-chs="add-group">
          ${ICONS.plus}
          <span class="chs-page__add-group-button-text">Добавить группу</span>
        </button>
      `;
    }

    handleEvent(e, { getStorageAffIds } = {}) {
      const t = e.target.closest("[data-chs]");
      if (!t) return false;
      const action = t.dataset.chs;
      const key = t.dataset.group;
      const group = key ? this.getGroup(key) : null;

      if (action === "add-group") {
        this.addGroup();
        return "rerender";
      }
      if (action === "remove-group" && group) {
        this.removeGroup(key);
        return "rerender";
      }
      if (action === "group-geo" && group && e.type === "change") {
        group.geoId = t.value;
        return "rerender";
      }
      if (action === "group-draft" && group) {
        if (e.type === "input") group.draft = t.value;
        return "silent";
      }
      if (action === "group-add-aff" && group) {
        const input = t
          .closest(".chs-page__segment-group")
          ?.querySelector("[data-chs='group-draft']");
        const ids = parseAffIds(input?.value || group.draft);
        group.affIds = mergeUnique(group.affIds, ids).list;
        group.draft = "";
        return "rerender";
      }
      if (action === "group-from-storage" && group) {
        if (!group.geoId) return "rerender";
        const ids = getStorageAffIds?.(group.geoId) || [];
        group.affIds = mergeUnique(group.affIds, ids).list;
        return "rerender";
      }
      if (action === "group-clear-aff" && group) {
        group.affIds = [];
        group.draft = "";
        this.expanded[key] = false;
        return "rerender";
      }
      if (action === "aff-remove" && group) {
        group.affIds = group.affIds.filter((x) => x !== t.dataset.id);
        return "rerender";
      }
      if (action === "aff-expand" && group) {
        this.expanded[key] = !this.expanded[key];
        return "rerender";
      }
      return false;
    }

    syncDraftsFromDom(root) {
      root.querySelectorAll("[data-chs='group-draft']").forEach((el) => {
        const g = this.getGroup(el.dataset.group);
        if (g) g.draft = el.value;
      });
    }
  }

  class CreateSegmentFeature extends Feature {
    constructor() {
      super({
        id: "create-segment",
        title: "Создание сегмента",
        group: "Сегментация",
      });
      this.name = "";
      this.editor = null;
    }

    onMount() {
      this.name = "";
      this.clearError();
      this.flash = null;
      this.editor = new SegmentGroupEditor({
        countries: this.ctx.store.state.countries,
      });
    }

    onUnmount() {
      this.editor = null;
    }

    render() {
      if (!this.editor) return "";
      return `
        <div class="chs-page chs-fade">
          ${renderMessage(this.flash?.type, this.flash?.text)}
          ${renderErrorBlock(this.error)}
          <div class="chs-message-card chs-message-card_info">
            <p class="chs-message-card__text">Новый сегмент с referral <b>webDefault</b>, operator group <b>276</b></p>
          </div>
          <input class="chs-input" data-chs="segment-name" placeholder="Название сегмента" value="${escapeHtml(this.name)}" />
          ${this.editor.render()}
          <div class="chs-page__bottom">
            <button type="button" class="chs-button ${this.loading ? "loading" : ""}" data-chs="submit" ${this.loading ? "disabled" : ""}>
              Создать
            </button>
          </div>
        </div>
      `;
    }

    async handleEvent(e) {
      const root = this.ctx.widget.contentEl;
      if (this.editor) this.editor.syncDraftsFromDom(root);

      const nameInput = e.target.closest("[data-chs='segment-name']");
      if (nameInput && e.type === "input") {
        this.name = nameInput.value;
        return true;
      }

      const editorResult = this.editor?.handleEvent(e, {
        getStorageAffIds: (geoId) => this.ctx.store.getBag(geoId)?.affIds || [],
      });
      if (editorResult === "rerender") {
        this.rerender();
        return true;
      }
      if (editorResult === "silent") return true;

      const submit = e.target.closest("[data-chs='submit']");
      if (submit && e.type === "click") {
        await this.submit();
        return true;
      }
      return false;
    }

    async submit() {
      this.clearError();
      this.flash = null;
      const filled = this.editor.filledGroups();
      if (!this.name.trim()) {
        this.setFlash("error", "Укажите название сегмента");
        this.rerender();
        return;
      }
      if (!filled.length) {
        this.setFlash(
          "error",
          "Нужна хотя бы одна заполненная группа (гео + aff id). Пустые группы удалите.",
        );
        this.rerender();
        return;
      }

      const parts = filled.map((g, i) =>
        buildCreatePart(g.geoId, g.affIds, PART_INDEXES[i] || String(i)),
      );

      const variables = {
        body: { mode: 2, parts },
        name: this.name.trim(),
        ...DEFAULT_CREATE_META,
        firstExecutionDate: defaultFirstExecutionDate(),
      };

      this.loading = true;
      this.rerender();
      try {
        const created = await this.ctx.api.createSegment(variables);
        const newId = created?.id;
        let verifyText = "";
        if (newId != null) {
          try {
            const seg = await this.ctx.api.getSegment(newId);
            verifyText = ` Проверен: «${seg.name}» (id ${seg.id}).`;
            const geoId = filled[0]?.geoId;
            if (geoId) {
              if (!this.ctx.store.getBag(geoId)) this.ctx.store.addGeo(geoId);
              this.ctx.store.addSegmentIds(geoId, [String(newId)]);
            }
          } catch (verifyErr) {
            verifyText = ` Создан id ${newId}, но проверка не удалась: ${verifyErr.message}`;
          }
        }
        this.setFlash(
          "success",
          `Сегмент создан.${newId != null ? ` id: ${newId}.` : ""}${verifyText}`,
        );
        this.name = "";
        this.editor = new SegmentGroupEditor({
          countries: this.ctx.store.state.countries,
        });
      } catch (err) {
        this.setError(err);
      } finally {
        this.loading = false;
        this.rerender();
      }
    }
  }

  class EditSegmentFeature extends Feature {
    constructor() {
      super({
        id: "edit-segment",
        title: "Редактирование сегмента",
        group: "Сегментация",
      });
      this.segmentIdInput = "";
      this.segment = null;
      this.editor = null;
    }

    onMount() {
      this.segmentIdInput = "";
      this.segment = null;
      this.editor = null;
      this.clearError();
      this.flash = null;
    }

    render() {
      const info = this.segment
        ? `<div class="chs-message-card chs-message-card_info">
            <p class="chs-message-card__text">
              id: <b>${escapeHtml(this.segment.id)}</b><br/>
              Название: <b>${escapeHtml(this.segment.name)}</b><br/>
              Автор: <b>${escapeHtml(this.segment.author?.name || "—")}</b>
            </p>
          </div>`
        : "";

      return `
        <div class="chs-page chs-fade">
          ${renderMessage(this.flash?.type, this.flash?.text)}
          ${renderErrorBlock(this.error)}
          <div class="chs-page__find-segment-group">
            <input class="chs-input" data-chs="find-id" placeholder="id сегмента" value="${escapeHtml(this.segmentIdInput)}" />
            <button type="button" class="chs-button ${this.loading && !this.segment ? "loading" : ""}" data-chs="find">Найти</button>
          </div>
          ${info}
          ${
            this.editor
              ? `
            ${this.editor.render()}
            <div class="chs-page__bottom">
              <button type="button" class="chs-button ${this.loading ? "loading" : ""}" data-chs="submit" ${this.loading ? "disabled" : ""}>
                Обновить
              </button>
            </div>`
              : ""
          }
        </div>
      `;
    }

    async handleEvent(e) {
      if (this.editor) this.editor.syncDraftsFromDom(this.ctx.widget.contentEl);

      const findInput = e.target.closest("[data-chs='find-id']");
      if (findInput && e.type === "input") {
        this.segmentIdInput = findInput.value;
        return true;
      }

      const editorResult = this.editor?.handleEvent(e, {
        getStorageAffIds: (geoId) => this.ctx.store.getBag(geoId)?.affIds || [],
      });
      if (editorResult === "rerender") {
        this.rerender();
        return true;
      }
      if (editorResult === "silent") return true;

      if (e.target.closest("[data-chs='find']") && e.type === "click") {
        await this.find();
        return true;
      }
      if (e.target.closest("[data-chs='submit']") && e.type === "click") {
        await this.submit();
        return true;
      }
      return false;
    }

    async find() {
      this.clearError();
      this.flash = null;
      const id = this.segmentIdInput.trim();
      if (!id) {
        this.setFlash("error", "Введите id сегмента");
        this.rerender();
        return;
      }
      this.loading = true;
      this.rerender();
      try {
        this.segment = await this.ctx.api.getSegment(id);
        const groups = extractEditableGroups(this.segment);
        this.editor = new SegmentGroupEditor({
          countries: this.ctx.store.state.countries,
        });
        this.editor.groups = [];
        this.editor.nextKey = 1;
        if (groups.length) {
          groups.forEach((g) =>
            this.editor.addGroup({ geoId: g.geoId, affIds: g.affIds }),
          );
        } else {
          this.editor.addGroup();
        }
        this.setFlash("success", "Сегмент загружен");
      } catch (err) {
        this.segment = null;
        this.editor = null;
        this.setError(err);
      } finally {
        this.loading = false;
        this.rerender();
      }
    }

    async submit() {
      if (!this.segment || !this.editor) return;
      this.clearError();
      this.flash = null;
      const filled = this.editor.filledGroups();
      if (!filled.length) {
        this.setFlash(
          "error",
          "Нужна хотя бы одна заполненная группа. Пустые удалите.",
        );
        this.rerender();
        return;
      }

      // Rebuild editable filters only for parts we control; prefer replacing
      // idCountry+partner on existing body when one part, else build create-like parts.
      const body = stripTypename(this.segment.body) || { mode: 2, parts: [] };
      if ("limit" in body) delete body.limit;
      if ("sort" in body) delete body.sort;

      const existingParts = body.parts || [];
      body.parts = filled.map((g, i) => {
        const existing = existingParts[i];
        if (existing) {
          const nodes = [...(existing.nodes || [])];
          const geoIdx = nodes.findIndex((n) => n.column === "idCountry");
          const partnerIdx = nodes.findIndex((n) => n.column === "partner");
          const geoNode = {
            operator: 6,
            table: "web_bet_users_info",
            column: "idCountry",
            values: [String(g.geoId)],
          };
          const partnerNode = {
            operator: 6,
            table: "web_bet_users_info",
            column: "partner",
            values: uniqIds(g.affIds),
          };
          if (geoIdx >= 0) nodes[geoIdx] = { ...nodes[geoIdx], ...geoNode };
          else nodes.unshift(geoNode);
          if (partnerIdx >= 0) {
            nodes[partnerIdx] = { ...nodes[partnerIdx], ...partnerNode };
          } else {
            const insertAt =
              geoIdx >= 0
                ? nodes.findIndex((n) => n.column === "idCountry") + 1
                : 1;
            nodes.splice(insertAt, 0, partnerNode);
          }
          return {
            index: existing.index || PART_INDEXES[i],
            nodes,
          };
        }
        return buildCreatePart(g.geoId, g.affIds, PART_INDEXES[i]);
      });

      const variables = segmentToUpdateVariables(this.segment, body);
      this.loading = true;
      this.rerender();
      try {
        await this.ctx.api.updateSegment(variables);
        this.segment = await this.ctx.api.getSegment(this.segment.id);
        this.setFlash("success", "Сегмент обновлён");
      } catch (err) {
        this.setError(err);
      } finally {
        this.loading = false;
        this.rerender();
      }
    }
  }

  class BulkUpdateFeature extends Feature {
    constructor() {
      super({
        id: "bulk-update",
        title: "Обновление aff id в сегментах",
        group: "Сегментация",
      });
      this.geoId = "";
      this.selected = new Set();
      this.checks = {}; // id -> { status, name, author, message }
      this.affExpanded = false;
    }

    onMount() {
      this.geoId = "";
      this.selected = new Set();
      this.checks = {};
      this.affExpanded = false;
      this.clearError();
      this.flash = null;
    }

    render() {
      const { store } = this.ctx;
      const geoOptions = store
        .listGeoBagIds()
        .map((id) => {
          const c = store.getCountry(id);
          return `<option value="${id}" ${String(id) === String(this.geoId) ? "selected" : ""}>${escapeHtml(c ? countryLabel(c) : id)}</option>`;
        })
        .join("");

      const bag = this.geoId ? store.getBag(this.geoId) : null;
      const segmentIds = bag?.segmentIds || [];
      const affIds = bag?.affIds || [];
      const allSelected =
        segmentIds.length > 0 &&
        segmentIds.every((id) => this.selected.has(id));

      const rows = segmentIds
        .map((id) => this.renderSegmentRow(id))
        .join("");

      return `
        <div class="chs-page chs-fade">
          <div data-chs="bulk-flash">${renderMessage(this.flash?.type, this.flash?.text)}</div>
          ${renderErrorBlock(this.error)}
          <select class="chs-select" data-chs="bulk-geo">
            <option value="">Выберите гео из storage</option>
            ${geoOptions}
          </select>
          ${
            bag
              ? `
            <div class="chs-section">
              <div class="chs-section__head">
                <div class="chs-row">
                  <span class="chs-section__title">Aff ID (только просмотр)</span>
                  ${countBadge(affIds.length, "в списке")}
                </div>
              </div>
              ${renderAffPreview(affIds, {
                expanded: this.affExpanded,
                editable: false,
                groupKey: "bulk",
              })}
            </div>
            <div class="chs-section">
              <div class="chs-section__head">
                <label class="chs-row">
                  <input type="checkbox" data-chs="select-all" ${allSelected ? "checked" : ""} />
                  <span>Выделить все</span>
                  ${countBadge(segmentIds.length, "сегментов")}
                </label>
                <button type="button" class="chs-button chs-button_light ${this.loading ? "loading" : ""}" data-chs="check-selected" ${this.loading || !this.selected.size ? "disabled" : ""}>
                  Проверить выделенные (${this.selected.size})
                </button>
              </div>
              <div class="chs-bulk-list">${rows || `<span class="chs-muted">Нет segment id для этого гео</span>`}</div>
            </div>
            <div class="chs-page__bottom">
              <button type="button" class="chs-button ${this.loading ? "loading" : ""}" data-chs="submit" ${this.loading || !this.selected.size ? "disabled" : ""}>
                Обновить aff id (${this.selected.size})
              </button>
            </div>`
              : `<p class="chs-muted">Сначала добавьте гео и списки в Хранилище</p>`
          }
        </div>
      `;
    }

    async handleEvent(e) {
      const t = e.target.closest("[data-chs]");
      if (!t) return false;
      const action = t.dataset.chs;

      if (action === "bulk-geo" && e.type === "change") {
        this.geoId = t.value;
        this.selected = new Set();
        this.checks = {};
        this.affExpanded = false;
        this.rerender();
        return true;
      }
      if (action === "aff-expand") {
        this.affExpanded = !this.affExpanded;
        this.rerender();
        return true;
      }
      if (action === "select-all") {
        if (e.type !== "change") return true;
        const bag = this.ctx.store.getBag(this.geoId);
        if (t.checked) this.selected = new Set(bag?.segmentIds || []);
        else this.selected = new Set();
        this.patchSelectionUi();
        return true;
      }
      if (action === "toggle-seg") {
        if (e.type !== "change") return true;
        const id = t.dataset.id;
        if (t.checked) this.selected.add(id);
        else this.selected.delete(id);
        this.patchSelectionUi();
        return true;
      }
      if (action === "check-seg") {
        await this.checkOne(t.dataset.id);
        return true;
      }
      if (action === "check-selected") {
        await this.checkSelected();
        return true;
      }
      if (action === "submit") {
        await this.submit();
        return true;
      }
      return false;
    }

    statusTextFor(id) {
      const check = this.checks[id];
      if (!check) return "";
      if (check.status === "found") {
        return `найден · ${escapeHtml(check.name || "")} · ${escapeHtml(check.author || "")} · статус: ${escapeHtml(formatSegmentStatus(check.segmentStatus))}`;
      }
      return escapeHtml(check.message || check.status);
    }

    checkResultFromSegment(seg) {
      return {
        status: "found",
        name: seg.name,
        author: seg.author?.name || "",
        segmentStatus: seg.status,
        message: "найден",
      };
    }

    rowClassFor(id) {
      const check = this.checks[id];
      if (check?.status === "found") return "is-found";
      if (check?.status === "missing") return "is-missing";
      if (check?.status === "error") return "is-error";
      return "";
    }

    renderSegmentRow(id) {
      return `
        <div class="chs-bulk-row ${this.rowClassFor(id)}" data-seg-row="${escapeHtml(id)}">
          <label class="chs-bulk-row__check">
            <input type="checkbox" data-chs="toggle-seg" data-id="${escapeHtml(id)}" ${this.selected.has(id) ? "checked" : ""} />
            <span>${escapeHtml(id)}</span>
          </label>
          <button type="button" class="chs-button chs-button_light" data-chs="check-seg" data-id="${escapeHtml(id)}">Проверить</button>
          <span class="chs-bulk-row__status">${this.statusTextFor(id)}</span>
        </div>`;
    }

    patchSelectionUi() {
      const root = this.ctx.widget.contentEl;
      if (!root) return;
      const bag = this.ctx.store.getBag(this.geoId);
      const segmentIds = bag?.segmentIds || [];
      const allSelected =
        segmentIds.length > 0 &&
        segmentIds.every((id) => this.selected.has(id));

      root.querySelectorAll("[data-chs='toggle-seg']").forEach((input) => {
        input.checked = this.selected.has(input.dataset.id);
      });
      const selectAll = root.querySelector("[data-chs='select-all']");
      if (selectAll) selectAll.checked = allSelected;

      const checkBtn = root.querySelector("[data-chs='check-selected']");
      if (checkBtn) {
        checkBtn.disabled = this.loading || !this.selected.size;
        checkBtn.textContent = `Проверить выделенные (${this.selected.size})`;
        checkBtn.classList.toggle("loading", this.loading);
      }
      const submitBtn = root.querySelector("[data-chs='submit']");
      if (submitBtn) {
        submitBtn.disabled = this.loading || !this.selected.size;
        submitBtn.textContent = `Обновить aff id (${this.selected.size})`;
        submitBtn.classList.toggle("loading", this.loading);
      }
    }

    patchRowCheck(id) {
      const root = this.ctx.widget.contentEl;
      const row = root?.querySelector(`[data-seg-row="${CSS.escape(String(id))}"]`);
      if (!row) return;
      row.classList.remove("is-found", "is-missing", "is-error");
      const cls = this.rowClassFor(id);
      if (cls) row.classList.add(cls);
      const status = row.querySelector(".chs-bulk-row__status");
      if (status) status.innerHTML = this.statusTextFor(id);
    }

    patchLoadingButtons(on) {
      const root = this.ctx.widget.contentEl;
      if (!root) return;
      ["check-selected", "submit"].forEach((chs) => {
        const btn = root.querySelector(`[data-chs='${chs}']`);
        if (!btn) return;
        btn.classList.toggle("loading", on);
        if (chs === "check-selected") {
          btn.disabled = on || !this.selected.size;
          btn.textContent = `Проверить выделенные (${this.selected.size})`;
        }
        if (chs === "submit") {
          btn.disabled = on || !this.selected.size;
          btn.textContent = `Обновить aff id (${this.selected.size})`;
        }
      });
    }

    async checkOne(id) {
      const btn = this.ctx.widget.contentEl?.querySelector(
        `[data-chs='check-seg'][data-id="${CSS.escape(String(id))}"]`,
      );
      if (btn) {
        btn.disabled = true;
        btn.classList.add("loading");
      }
      try {
        const seg = await this.ctx.api.getSegment(id);
        this.checks[id] = this.checkResultFromSegment(seg);
      } catch (err) {
        this.checks[id] = {
          status: "missing",
          message: err.message || "не найден",
        };
      }
      this.patchRowCheck(id);
      if (btn) {
        btn.disabled = false;
        btn.classList.remove("loading");
      }
    }

    async checkSelected() {
      const ids = [...this.selected];
      if (!ids.length) return;
      this.loading = true;
      this.patchLoadingButtons(true);
      let found = 0;
      for (const id of ids) {
        try {
          const seg = await this.ctx.api.getSegment(id);
          this.checks[id] = this.checkResultFromSegment(seg);
          found += 1;
        } catch (err) {
          this.checks[id] = {
            status: "missing",
            message: err.message || "не найден",
          };
        }
        this.patchRowCheck(id);
      }
      this.loading = false;
      this.patchLoadingButtons(false);
      this.setFlash(
        found === ids.length ? "success" : "error",
        `Проверка: найдено ${found}/${ids.length}`,
      );
      this.patchFlashOnly();
    }

    patchFlashOnly() {
      const flashEl = this.ctx.widget.contentEl?.querySelector(
        "[data-chs='bulk-flash']",
      );
      if (!flashEl) return;
      flashEl.innerHTML = renderMessage(this.flash?.type, this.flash?.text);
    }

    async submit() {
      this.clearError();
      this.flash = null;
      const bag = this.ctx.store.getBag(this.geoId);
      if (!bag?.affIds?.length) {
        this.setFlash("error", "В storage нет aff id для этого гео");
        this.rerender();
        return;
      }
      const ids = [...this.selected];
      if (!ids.length) return;

      this.loading = true;
      this.rerender();

      const results = [];
      for (const id of ids) {
        try {
          const seg = await this.ctx.api.getSegment(id);
          const { body, replaced, missing, partsCount } = replacePartnerInBody(
            seg.body,
            bag.affIds,
          );
          if (replaced === 0) {
            results.push({
              id,
              ok: false,
              message: `фильтра partner нет (групп: ${partsCount})`,
            });
            this.checks[id] = {
              ...this.checkResultFromSegment(seg),
              status: "error",
              message: "фильтра partner нет",
            };
            this.patchRowCheck(id);
            continue;
          }
          const variables = segmentToUpdateVariables(seg, body);
          await this.ctx.api.updateSegment(variables);
          results.push({
            id,
            ok: true,
            message: `ok · заменено в ${replaced} группах${missing ? `, без partner: ${missing}` : ""}`,
          });
          this.checks[id] = {
            ...this.checkResultFromSegment(seg),
            message: "обновлён",
          };
          this.patchRowCheck(id);
        } catch (err) {
          results.push({ id, ok: false, message: err.message });
          this.checks[id] = {
            status: "error",
            message: err.message,
          };
          if (!this.error) this.setError(err);
        }
      }

      const okCount = results.filter((r) => r.ok).length;
      this.setFlash(
        okCount === results.length ? "success" : "error",
        `Готово: ${okCount}/${results.length}. ${results.map((r) => `${r.id}: ${r.message}`).join("; ")}`,
      );
      this.loading = false;
      this.rerender();
    }
  }

  // ─── Widget ─────────────────────────────────────────────────────────────────
  class CHSWidget {
    constructor({ api, store, features, menu, storage }) {
      this.api = api;
      this.store = store;
      this.features = features;
      this.menu = menu;
      this.storage = storage;
      this.pages = Object.fromEntries(
        [menu, storage, ...features].map((f) => [f.id, f]),
      );
      this.current = menu;
      this.isOpened = false;
      this.bootLoading = false;
      this.rootEl = null;
      this.contentEl = null;
      this.globalError = null;

      const ctx = { api, store, widget: this, features };
      [menu, storage, ...features].forEach((f) => f.setContext(ctx));
    }

    shellHtml() {
      return `
        <div id="chsWidget" class="chs-widget">
          <div class="chs-header">
            <h1 class="chs-header__title">CRM Helper v${VERSION}</h1>
            <div class="chs-header__right">
              <button type="button" class="chs-header__button chs-button chs-button_light" id="chsWidgetStorage" title="Хранилище">${ICONS.storage}</button>
              <button type="button" class="chs-header__button chs-button chs-button_light" id="chsWidgetRefresh" title="Обновить">${ICONS.refresh}</button>
              <button type="button" class="chs-header__button chs-button chs-button_light" id="chsWidgetClose" title="Закрыть">${ICONS.close}</button>
            </div>
          </div>
          <div class="chs-title">
            <button type="button" id="chsWidgetReturn" class="chs-title__return chs-button chs-button_light hidden">
              ${ICONS.back}<span class="chs-title__return-text">Назад</span>
            </button>
            <h4 id="chsWidgetTitle" class="chs-title__page-name">Меню</h4>
          </div>
          <div id="chsWidgetContent" class="chs-content"></div>
          <div id="chsWidgetBoot" class="chs-boot hidden"><div class="chs-spinner"></div><span>Загрузка…</span></div>
        </div>
      `;
    }

    inject(root) {
      root.innerHTML = this.shellHtml();
      this.rootEl = root.querySelector("#chsWidget");
      this.contentEl = root.querySelector("#chsWidgetContent");

      root
        .querySelector("#chsWidgetClose")
        .addEventListener("click", () => this.close());
      root
        .querySelector("#chsWidgetRefresh")
        .addEventListener("click", () => this.refresh());
      root
        .querySelector("#chsWidgetReturn")
        .addEventListener("click", () => this.openPage("menu"));
      root
        .querySelector("#chsWidgetStorage")
        .addEventListener("click", () => this.openPage("storage"));

      this.contentEl.addEventListener("click", (e) => this.onContentEvent(e));
      this.contentEl.addEventListener("change", (e) => this.onContentEvent(e));
      this.contentEl.addEventListener("input", (e) => this.onContentEvent(e));

      this.mountCurrent();
    }

    async onContentEvent(e) {
      const errToggle = e.target.closest("[data-chs='error-toggle']");
      if (errToggle && e.type === "click") {
        if (this.current.error) {
          this.current.error.expanded = !this.current.error.expanded;
          this.rerender();
        }
        return;
      }
      await this.current.handleEvent(e);
    }

    setBootLoading(on) {
      this.bootLoading = on;
      const el = this.rootEl?.querySelector("#chsWidgetBoot");
      if (el) el.classList.toggle("hidden", !on);
    }

    open() {
      this.rootEl?.classList.add("opened");
      this.isOpened = true;
    }

    close() {
      this.rootEl?.classList.remove("opened");
      this.isOpened = false;
    }

    toggleOpen() {
      this.isOpened ? this.close() : this.open();
    }

    openPage(id) {
      const next = this.pages[id] || this.menu;
      if (this.current?.onUnmount) this.current.onUnmount();
      this.current = next;
      if (this.current?.onMount) this.current.onMount();
      this.mountCurrent();
    }

    refresh() {
      if (this.current?.onUnmount) this.current.onUnmount();
      if (this.current?.onMount) this.current.onMount();
      this.mountCurrent();
    }

    mountCurrent() {
      const title = this.rootEl?.querySelector("#chsWidgetTitle");
      const back = this.rootEl?.querySelector("#chsWidgetReturn");
      if (title) title.textContent = this.current.title;
      if (back) {
        back.classList.toggle("hidden", this.current.id === "menu");
      }
      this.rerender();
    }

    rerender() {
      if (!this.contentEl) return;
      this.contentEl.innerHTML = this.current.render();
    }
  }

  // ─── Styles ─────────────────────────────────────────────────────────────────
  const CHS_STYLES = `
#chsRoot, #chsRoot * { box-sizing: border-box; font-family: Roboto, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
#chsToggleButton {
  appearance: none;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  position: relative;
  width: 40px;
  height: 40px;
  margin: 0;
  padding: 0;
  border: none;
  border-radius: 4px;
  background-color: transparent;
  color: rgb(176, 190, 197);
  font-family: Arial, sans-serif;
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
  user-select: none;
  outline: none;
  transition: background-color 0.3s cubic-bezier(0.4, 0, 0.2, 1);
  -webkit-tap-highlight-color: transparent;
}
#chsToggleButton:hover {
  background-color: #37474f;
}
.chs-widget {
  position: fixed; top: 24px; right: 24px; z-index: 2147483000;
  width: 600px; max-height: 750px; display: none; flex-direction: column;
  overflow: hidden; color: #1e1e1e; background: #fff; border-radius: 10px;
  box-shadow: 0 8px 28px rgba(30,30,30,.12); border: 1px solid #eee;
}
.chs-widget.opened { display: flex; }
.chs-header {
  display: flex; align-items: center; justify-content: space-between;
  padding: 8px 8px 8px 16px; border-bottom: 1px solid #ececec; flex-shrink: 0;
}
.chs-header__title { font-size: 17px; font-weight: 600; margin: 0; }
.chs-header__right { display: flex; gap: 2px; }
.chs-title { position: relative; display: flex; align-items: center; justify-content: center; padding: 10px 16px; min-height: 40px; flex-shrink: 0; }
.chs-title__return.chs-button { position: absolute; left: 16px; top: 50%; transform: translateY(-50%); gap: 4px; }
.chs-title__page-name { margin: 0; text-align: center; font-size: 15px; font-weight: 600; }
.chs-content { overflow: auto; padding: 14px 16px 16px; flex: 1; scrollbar-width: thin; scrollbar-color: #8659c2 transparent; }
.chs-boot {
  position: absolute; inset: 0; background: rgba(255,255,255,.72);
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; z-index: 5;
}
.chs-spinner {
  width: 28px; height: 28px; border: 3px solid #ececec; border-bottom-color: #8659c2;
  border-radius: 50%; animation: chs-rot 0.8s linear infinite;
}
@keyframes chs-rot { to { transform: rotate(360deg); } }
.chs-fade { animation: chs-fade .18s ease; }
@keyframes chs-fade { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
.chs-button {
  padding: 8px 14px; display: inline-flex; align-items: center; justify-content: center; gap: 4px;
  border: none; border-radius: 8px; background: #8659c2; color: #fff; font-weight: 700;
  font-size: 13px; cursor: pointer; transition: background .2s; position: relative;
}
.chs-button:hover { background: #713cb7; }
.chs-button:disabled { background: #dfdfdf; cursor: not-allowed; }
.chs-button_light { background: transparent; color: #8659c2; padding: 4px 10px; }
.chs-button_light:hover { background: rgba(134,89,194,.06); }
.chs-button_red { background: #d32f2f; }
.chs-button_red:hover { background: #af2929; }
.chs-button.loading { color: transparent !important; }
.chs-button.loading:after {
  content: ""; position: absolute; width: 16px; height: 16px; border: 2px solid #fff;
  border-bottom-color: transparent; border-radius: 50%; animation: chs-rot .7s linear infinite;
}
.chs-input, .chs-select, .chs-textarea {
  width: 100%; padding: 8px 12px; border-radius: 8px; border: 2px solid #dfdfdf;
  font-size: 14px; outline: none; background: #fff;
}
.chs-input:focus, .chs-select:focus, .chs-textarea:focus { border-color: #8659c2; }
.chs-textarea { min-height: 72px; resize: vertical; }
.chs-message-card {
  display: flex; align-items: flex-start; gap: 8px; border-radius: 8px;
  padding: 10px 14px; font-size: 13px; line-height: 1.4;
}
.chs-message-card p,
.chs-message-card__text,
.chs-page__profile-text { margin: 0; }
.chs-message-card_info { color: #0697d8; background: #e1f4fc; }
.chs-message-card_warn { color: #c62828; background: #ffebee; }
.chs-message-card_success { color: #2e7d32; background: #e8f5e9; }
.chs-error {
  border: 1px solid #ffcdd2; background: #fff5f5; border-radius: 8px; padding: 10px 12px; margin-bottom: 10px;
}
.chs-error__head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.chs-error__title { font-weight: 700; color: #c62828; font-size: 13px; }
.chs-error__msg { margin: 6px 0 0; font-size: 13px; color: #5f2120; }
.chs-error__body {
  margin: 8px 0 0; padding: 8px; max-height: 220px; overflow: auto;
  background: #1e1e1e; color: #eee; border-radius: 6px; font-size: 11px; line-height: 1.35;
}
.chs-page, .chs-page__pages-list, .chs-page__segment-group-list, .chs-page__segment-group,
.chs-nav-group, .chs-section, .chs-id-list { display: flex; flex-direction: column; gap: 8px; }
.chs-storage-detail { display: flex; flex-direction: column; gap: 16px; }
.chs-page { gap: 12px; }
.chs-page__subtitle { margin: 0; font-size: 13px; font-weight: 700; color: #666; }
.chs-page__page-name { margin: 0; font-size: 15px; }
.chs-page__link-button { justify-content: space-between; width: 100%; text-align: left; padding: 10px 12px; }
.chs-page__link-button-text { margin: 0; font-size: 15px; font-weight: 500; }
.chs-page__segment-group {
  padding: 12px; border: 1px solid #ececec; border-radius: 10px; background: #fafafa; gap: 10px;
}
.chs-page__segment-group-head, .chs-section__head, .chs-aff-preview__meta, .chs-row,
.chs-page__affiliate-id-group, .chs-page__find-segment-group, .chs-page__bottom,
.chs-storage-detail__head, .chs-id-row, .chs-bulk-row { display: flex; align-items: center; gap: 8px; }
.chs-page__segment-group-head, .chs-section__head, .chs-storage-detail__head, .chs-aff-preview__meta { justify-content: space-between; }
.chs-page__bottom { justify-content: flex-end; margin-top: 4px; }
.chs-page__add-group-button { width: 100%; gap: 6px; padding: 10px; }
.chs-aff-preview__meta { padding-bottom: 8px; }
.chs-aff-preview__list { display: flex; flex-wrap: wrap; gap: 6px; }
.chs-chip {
  display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px;
  border-radius: 999px; background: #efe7f8; color: #5b3b8c; font-size: 12px;
}
.chs-chip__remove { border: none; background: transparent; color: inherit; cursor: pointer; font-size: 14px; line-height: 1; padding: 0 2px; }
.chs-muted { color: #888; font-size: 13px; }
.chs-count {
  display: inline-flex; align-items: baseline; gap: 4px;
  padding: 2px 8px; border-radius: 999px; background: #f3eef9;
  color: #5b3b8c; font-size: 12px; white-space: nowrap;
}
.chs-count b { font-size: 13px; font-weight: 700; }
.chs-section__title { font-size: 13px; font-weight: 700; color: #444; }
.chs-geo-item__counts { display: flex; flex-wrap: wrap; gap: 4px; }
.chs-storage { display: grid; grid-template-columns: 200px 1fr; gap: 12px; min-height: 280px; }
.chs-storage__sidebar, .chs-geo-list { display: flex; flex-direction: column; gap: 8px; }
.chs-geo-item {
  display: flex; flex-direction: column; align-items: flex-start; gap: 2px;
  padding: 8px 10px; border: 1px solid #ececec; border-radius: 8px; background: #fff;
  cursor: pointer; text-align: left;
}
.chs-geo-item.is-active { border-color: #8659c2; background: #f6f1fc; }
.chs-bulk-list { display: flex; flex-direction: column; gap: 6px; max-height: 320px; overflow: auto; }
.chs-bulk-row {
  padding: 8px 10px; border-radius: 8px; border: 1px solid #ececec; background: #fff;
  display: grid; grid-template-columns: 1fr auto; grid-template-rows: auto auto; gap: 4px 8px;
}
.chs-bulk-row__check { display: flex; align-items: center; gap: 8px; font-weight: 600; }
.chs-bulk-row__status { grid-column: 1 / -1; font-size: 12px; color: #666; }
.chs-bulk-row.is-found { border-color: #a5d6a7; background: #f1f8f2; }
.chs-bulk-row.is-missing, .chs-bulk-row.is-error { border-color: #ef9a9a; background: #fff5f5; }
.hidden { display: none !important; }
@media (max-width: 640px) {
  .chs-widget { width: calc(100vw - 24px); right: 12px; top: 12px; max-height: calc(100vh - 24px); }
  .chs-storage { grid-template-columns: 1fr; }
}
`;

  // ─── App ────────────────────────────────────────────────────────────────────
  class App {
    constructor() {
      this.store = new CHSStore();
      this.api = new CHSGraphService(CHSHttpService);
      this.menu = new MenuFeature();
      this.storage = new StorageFeature();
      this.features = [
        new CreateSegmentFeature(),
        new EditSegmentFeature(),
        new BulkUpdateFeature(),
      ];
      this.widget = new CHSWidget({
        api: this.api,
        store: this.store,
        features: this.features,
        menu: this.menu,
        storage: this.storage,
      });
    }

    addStyles() {
      if (document.getElementById("chsStyles")) return;
      const style = document.createElement("style");
      style.id = "chsStyles";
      style.textContent = CHS_STYLES;
      document.head.appendChild(style);
    }

    createRoot() {
      let root = document.getElementById("chsRoot");
      if (!root) {
        root = document.createElement("div");
        root.id = "chsRoot";
        document.body.appendChild(root);
      }
      return root;
    }

    injectToggleButton(mountSelector) {
      const placement =
        (mountSelector && document.querySelector(mountSelector)) ||
        document.body;

      let btn = document.getElementById("chsToggleButton");
      if (!btn) {
        btn = document.createElement("button");
        btn.id = "chsToggleButton";
        btn.type = "button";
        btn.textContent = "CHS";
        btn.title = "CRM Helper";
        btn.addEventListener("click", () => this.onToggleClick());
        placement.appendChild(btn);
      }
      return btn;
    }

    needsBootstrap() {
      const { profile, countries } = this.store.state;
      const hasProfile = Boolean(
        profile?.name && profile?.login && profile?.reddyId,
      );
      const hasCountries = Array.isArray(countries) && countries.length > 0;
      return !hasProfile || !hasCountries;
    }

    async onToggleClick() {
      this.widget.toggleOpen();
      if (!this.widget.isOpened) return;
      await this.ensureBootstrapped();
    }

    async ensureBootstrapped() {
      if (!this.needsBootstrap()) return;
      if (this._bootPromise) return this._bootPromise;
      this._bootPromise = this.bootstrap().finally(() => {
        this._bootPromise = null;
      });
      return this._bootPromise;
    }

    async bootstrap() {
      this.widget.setBootLoading(true);
      try {
        const [profile, countries] = await Promise.all([
          this.api.getOperator(),
          this.api.getCountries(),
        ]);
        this.store.setProfile({
          name: profile.name,
          login: profile.login,
          reddyId: profile.reddyId,
        });
        this.store.setCountries(countries);
        this.menu.clearError();
      } catch (err) {
        this.menu.setError(err);
      } finally {
        this.widget.setBootLoading(false);
        this.widget.openPage("menu");
      }
    }

    /**
     * @param {string} [mountSelector] CSS selector for the toggle button parent (class/id)
     */
    init(mountSelector = CHS_MOUNT_SELECTOR) {
      this.addStyles();
      const root = this.createRoot();
      this.widget.inject(root);
      this.injectToggleButton(mountSelector);
      // Widget stays closed; profile/countries load on first open
      return this;
    }
  }

  // Public API
  window.CHS = {
    App,
    parseAffIds,
    uniqIds,
    init: (mountSelector) => new App().init(mountSelector),
  };

  // Auto-start (change CHS_MOUNT_SELECTOR above for placement)
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () =>
      window.CHS.init(CHS_MOUNT_SELECTOR),
    );
  } else {
    window.CHS.init(CHS_MOUNT_SELECTOR);
  }
})();

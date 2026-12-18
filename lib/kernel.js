/* dsh-share-html 内核（由 scripts/build.mjs 从 src/host 打包，勿手改）
 * 打包而非直接 import .ts：npm 包不能依赖 Node 的类型剥离实验特性。
 */

// src/host/model.ts
function emptyDropped() {
  return { systemMessages: 0, injectedUserContext: 0, attachmentBytes: 0, unknownEvents: 0, pendingToolCalls: 0 };
}

// src/host/events.ts
function asRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : null;
}
function asString(value) {
  return typeof value === "string" ? value : void 0;
}
function asNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : void 0;
}

// src/host/project.ts
var DEFAULT_TITLE = "Untitled session";
var USER_SOURCE_KINDS = /* @__PURE__ */ new Set(["user"]);
function project(events, options = {}) {
  const dropped = emptyDropped();
  const turns = [];
  let current = null;
  let sessionTitle;
  let sessionId = options.sessionId;
  let lastModel;
  const pendingCalls = /* @__PURE__ */ new Map();
  const callOwner = /* @__PURE__ */ new Map();
  const openTurn = (user, at) => {
    const turn = {
      index: turns.length + 1,
      user,
      assistants: [],
      // 默认 open：只有真的收到 turn/end 才算结束
      status: "open"
    };
    if (at !== void 0) turn.startedAt = at;
    turns.push(turn);
    current = turn;
    return turn;
  };
  const ensureTurn = () => current ?? openTurn(null);
  const assistantSlot = /* @__PURE__ */ new Map();
  const clearStepSlots = () => assistantSlot.clear();
  const getAssistant = (turnNo, stepNo, at) => {
    const key = `${turnNo}:${stepNo}`;
    const existing = assistantSlot.get(key);
    if (existing) return existing;
    const turn = ensureTurn();
    const msg = { id: `a-${turnNo}-${stepNo}-${turn.assistants.length}`, role: "assistant", blocks: [], step: stepNo };
    if (at !== void 0) msg.at = at;
    turn.assistants.push(msg);
    assistantSlot.set(key, msg);
    return msg;
  };
  for (const raw of events) {
    const type = asString(raw.type) ?? "";
    const data = asRecord(raw.data) ?? {};
    const at = asNumber(raw.time);
    switch (type) {
      case "session/title": {
        const title = asString(data.title);
        if (title && title.trim()) sessionTitle = title.trim();
        break;
      }
      case "request/context": {
        const model2 = asString(data.model);
        if (model2) lastModel = model2;
        break;
      }
      // ---- 硬约束：直接丢弃 ------------------------------------------------
      case "system/message":
      case "developer/message": {
        dropped.systemMessages += 1;
        break;
      }
      // ---- 用户消息 -------------------------------------------------------
      case "user/message": {
        const msg = asRecord(data);
        if (!msg) break;
        const kind = asString(asRecord(msg.source)?.kind);
        if (!kind || !USER_SOURCE_KINDS.has(kind)) {
          dropped.injectedUserContext += 1;
          break;
        }
        const user = projectUserMessage(msg, at, dropped);
        if (!user) break;
        openTurn(user, at);
        clearStepSlots();
        break;
      }
      // ---- 助手消息 -------------------------------------------------------
      case "assistant/message": {
        const msg = asRecord(data.message);
        if (!msg) break;
        const turnNo = asNumber(data.turn) ?? ensureTurn().index;
        const stepNo = asNumber(data.step) ?? 1;
        const target = getAssistant(turnNo, stepNo, at);
        if (lastModel && !target.model) target.model = lastModel;
        collectAssistantBlocks(msg, target, dropped);
        break;
      }
      // ---- 工具调用 -------------------------------------------------------
      case "tool/call": {
        const callId = asString(data.callId);
        const name = asString(data.name) ?? "tool";
        const rawArgs = data.arguments;
        const argsText = typeof rawArgs === "string" ? rawArgs : rawArgs === void 0 ? void 0 : JSON.stringify(rawArgs);
        const turnNo = asNumber(data.turn) ?? ensureTurn().index;
        const stepNo = asNumber(data.step) ?? 1;
        const owner = getAssistant(turnNo, stepNo, at);
        const block = { kind: "tool", name, status: "pending" };
        if (callId) block.callId = callId;
        if (argsText !== void 0) block.args = argsText;
        const fields = argsToFields(rawArgs);
        if (fields.length) block.argsFields = fields;
        if (name === "ask_user_question" || name === "request_user_input") {
          const questions = parseAskedQuestions(rawArgs);
          if (questions.length) block.questions = questions;
        }
        owner.blocks.push(block);
        if (callId) {
          pendingCalls.set(callId, block);
          callOwner.set(callId, owner);
        }
        break;
      }
      // ---- 工具结果 -------------------------------------------------------
      case "tool/result": {
        const msg = asRecord(data.message);
        if (!msg) break;
        const callId = asString(msg.toolCallId) ?? asString(asRecord(msg.source)?.callId);
        if (!callId) break;
        const block = pendingCalls.get(callId);
        const owner = callOwner.get(callId);
        if (!block || !owner) break;
        const text = partsToText(msg.content);
        const isError = msg.isError === true || asRecord(data)?.isError === true;
        applyResult(block, text, isError, options.maxToolResultChars);
        const resultImages = extractImages(msg.content);
        if (resultImages.length) block.resultImages = resultImages;
        if (block.questions?.length) {
          const answers = parseAskedAnswers(text);
          if (answers.length) block.answers = answers;
        }
        break;
      }
      // ---- 轮次与步骤边界 -----------------------------------------------
      case "turn/start": {
        if (current !== null && current.startedAt === void 0 && at !== void 0) current.startedAt = at;
        break;
      }
      case "turn/end": {
        if (current !== null) {
          current.status = "closed";
          if (at !== void 0) current.endedAt = at;
          const reasonKind = asString(asRecord(data.reason)?.kind);
          current.endReason = reasonKind === "aborted" || reasonKind === "interrupted" || reasonKind === "error" ? reasonKind : "completed";
        }
        current = null;
        clearStepSlots();
        break;
      }
      // ---- 本轮文件改动摘要 -----------------------------------------------
      // 事件本身只有 {turn}，明细靠 options.changes 从 Host 取回。
      // 挂到本轮最后一条 assistant 消息上，渲染在轮末（与 DSH 的位置一致）。
      case "workspace/changes": {
        const changes = options.changes?.get(raw.seq ?? -1);
        if (!changes || !changes.files.length) break;
        const turnNo = asNumber(data.turn);
        const turn = turnNo !== void 0 ? turns.find((t) => t.index === turnNo) ?? current : current;
        if (!turn) break;
        const last = turn.assistants[turn.assistants.length - 1];
        if (last) {
          last.blocks.push(changes);
        } else {
          const host = { id: `changes-${turn.index}`, role: "assistant", blocks: [changes] };
          if (at !== void 0) host.at = at;
          turn.assistants.push(host);
        }
        break;
      }
      // ---- 交付文件卡片 -----------------------------------------------
      // AI 生成/修改完文件后主动交付的东西。DSH 在轮末渲染成文件卡片，
      // 带一句面向读者的说明。旧实现完全没处理这个事件，所以产出的文件不显示。
      case "deliverables/presented": {
        const list = Array.isArray(data.files) ? data.files : [];
        const files = list.map((item) => {
          const rec = asRecord(item);
          const path = asString(rec?.path);
          if (!path) return null;
          const description = asString(rec?.description);
          const file = { path };
          if (description && description.trim()) file.description = description.trim();
          return file;
        }).filter((f) => f !== null);
        if (!files.length) break;
        const turn = current;
        if (!turn) break;
        turn.assistants.push({
          id: `deliverables-${turn.index}-${raw.seq ?? 0}`,
          role: "assistant",
          blocks: [{ kind: "deliverables", files }]
        });
        break;
      }
      case "step/end":
        break;
      default: {
        break;
      }
    }
  }
  for (const turn of turns) {
    for (let i = 0; i < turn.assistants.length; i += 1) {
      const msg = turn.assistants[i];
      if (!msg) continue;
      const kept = msg.blocks.filter((b) => !(b.kind === "tool" && b.status === "pending" && b.questions === void 0));
      if (kept.length === msg.blocks.length) continue;
      dropped.pendingToolCalls += msg.blocks.length - kept.length;
      turn.assistants[i] = { ...msg, blocks: kept };
    }
  }
  for (const turn of turns) {
    turn.answerStep = latestAnswerStep(turn);
  }
  const rawImages = options.images;
  const imageMap = rawImages instanceof Map ? rawImages : void 0;
  const lookup = (ref) => ref === void 0 ? void 0 : imageMap?.get(ref.attachmentId);
  const rawDeliverable = options.deliverableImages;
  const deliverableMap = rawDeliverable instanceof Map ? rawDeliverable : void 0;
  for (const turn of turns) {
    if (turn.user) {
      const userImages = [];
      const keptBlocks = [];
      for (const block of turn.user.blocks) {
        if (block.kind !== "files") {
          keptBlocks.push(block);
          continue;
        }
        const kept = [];
        for (const f of block.files) {
          const img = lookup(f.image);
          if (img) userImages.push({ ...img, ...f.name ? { name: f.name } : {} });
          else kept.push(f);
        }
        if (kept.length) keptBlocks.push({ kind: "files", files: kept });
      }
      if (userImages.length) keptBlocks.push({ kind: "images", images: userImages });
      turn.user.blocks = keptBlocks;
    }
    for (const msg of turn.assistants) {
      for (const block of msg.blocks) {
        if (block.kind === "tool" && block.resultImages?.length) {
          const imgs = block.resultImages.map(lookup).filter((i) => i !== void 0);
          if (imgs.length) block.resultImageData = imgs;
        }
        if (block.kind === "deliverables" && deliverableMap) {
          for (const file of block.files) {
            const img = deliverableMap.get(file.path);
            if (img) file.image = img;
          }
        }
        if (block.kind === "images") {
          const refs = block.imageRefs ?? [];
          const imgs = refs.map(lookup).filter((i) => i !== void 0);
          if (imgs.length) block.images = imgs;
        }
      }
    }
  }
  const model = {
    id: sessionId ?? "",
    title: options.title?.trim() || sessionTitle || DEFAULT_TITLE,
    turns: pruneEmptyTurns(turns),
    dropped
  };
  if (options.exportedAt !== void 0) model.exportedAt = options.exportedAt;
  return model;
}
function projectUserMessage(msg, at, dropped) {
  const blocks = [];
  const files = [];
  if (typeof msg.content === "string") {
    if (msg.content.trim()) blocks.push({ kind: "text", md: msg.content });
  } else if (Array.isArray(msg.content)) {
    for (const part of msg.content) {
      const p = asRecord(part);
      if (!p) continue;
      switch (p.type) {
        case "text": {
          const text = asString(p.text);
          if (text && text.trim()) blocks.push({ kind: "text", md: text });
          break;
        }
        case "image": {
          dropped.attachmentBytes += 1;
          const a = asRecord(p.attachment);
          const meta = {
            name: asString(a?.name) ?? asString(p.name) ?? "image",
            type: "IMG"
          };
          const bytes = asNumber(a?.bytes) ?? asNumber(p.bytes) ?? asNumber(p.size);
          if (bytes !== void 0) meta.bytes = bytes;
          const image = asImageRef(a);
          if (image) meta.image = image;
          files.push(meta);
          break;
        }
        case "file":
        case "attachment": {
          const a = asRecord(p.attachment);
          const name = asString(a?.name) ?? asString(p.name) ?? asString(p.filename);
          if (!name) {
            dropped.attachmentBytes += 1;
            break;
          }
          const meta = { name, type: fileType(name) };
          const mediaType = asString(a?.mediaType);
          if (mediaType) meta.type = mediaType;
          const bytes = asNumber(a?.bytes) ?? asNumber(p.bytes) ?? asNumber(p.size);
          if (bytes !== void 0) meta.bytes = bytes;
          files.push(meta);
          break;
        }
        default:
          break;
      }
    }
  }
  if (files.length) blocks.push({ kind: "files", files });
  if (!blocks.length) return null;
  const id = asString(msg.id) ?? `u-${at ?? 0}`;
  const message = { id, role: "user", blocks };
  if (at !== void 0) message.at = at;
  return message;
}
function collectAssistantBlocks(msg, target, dropped) {
  if (typeof msg.content === "string") {
    if (msg.content.trim()) target.blocks.push({ kind: "text", md: msg.content });
    return;
  }
  if (!Array.isArray(msg.content)) return;
  for (const part of msg.content) {
    const p = asRecord(part);
    if (!p) continue;
    switch (p.type) {
      case "text": {
        const text = asString(p.text);
        if (text && text.trim()) target.blocks.push({ kind: "text", md: text });
        break;
      }
      case "reasoning":
      case "thinking": {
        const text = asString(p.text) ?? asString(p.thinking);
        if (text && text.trim()) target.blocks.push({ kind: "reasoning", text });
        break;
      }
      case "image": {
        const a = asRecord(p.attachment);
        const image = asImageRef(a);
        if (image) {
          target.blocks.push({ kind: "images", images: [], imageRefs: [image] });
        }
        dropped.attachmentBytes += 1;
        break;
      }
      case "file":
      case "attachment": {
        const a = asRecord(p.attachment);
        const name = asString(a?.name) ?? asString(p.name) ?? asString(p.filename);
        if (!name) {
          dropped.attachmentBytes += 1;
          break;
        }
        const meta = { name, type: asString(a?.mediaType) ?? fileType(name) };
        const bytes = asNumber(a?.bytes) ?? asNumber(p.bytes) ?? asNumber(p.size);
        if (bytes !== void 0) meta.bytes = bytes;
        target.blocks.push({ kind: "files", files: [meta] });
        break;
      }
      case "tool-call":
      case "tool-call-delta":
        break;
      default:
        break;
    }
  }
}
function applyResult(block, text, isError, maxChars) {
  block.status = isError ? "error" : "ok";
  let value = text;
  if (maxChars !== void 0 && maxChars >= 0 && value.length > maxChars) {
    value = value.slice(0, maxChars);
    block.truncated = true;
  }
  block.result = value;
}
function extractImages(content) {
  if (!Array.isArray(content)) return [];
  const out = [];
  for (const part of content) {
    const rec = asRecord(part);
    if (rec?.type !== "image") continue;
    const ref = asImageRef(rec.attachment);
    if (ref) out.push(ref);
  }
  return out;
}
function asImageRef(value) {
  const rec = asRecord(value);
  if (!rec) return null;
  const attachmentId = asString(rec.attachmentId);
  const mediaType = asString(rec.mediaType);
  if (!attachmentId || !mediaType || !mediaType.startsWith("image/")) return null;
  const ref = { attachmentId, mediaType };
  const bytes = asNumber(rec.bytes);
  if (bytes !== void 0) ref.bytes = bytes;
  const width = asNumber(rec.width);
  if (width !== void 0) ref.width = width;
  const height = asNumber(rec.height);
  if (height !== void 0) ref.height = height;
  const name = asString(rec.name);
  if (name) ref.name = name;
  return ref;
}
function partsToText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const out = [];
  for (const part of content) {
    const p = asRecord(part);
    if (!p) continue;
    const text = asString(p.text);
    if (text !== void 0) out.push(text);
    else if (p.type === "image") out.push("[image]");
  }
  return out.join("\n");
}
function parseAskedQuestions(rawArgs) {
  let parsed = rawArgs;
  if (typeof rawArgs === "string") {
    try {
      parsed = JSON.parse(rawArgs);
    } catch {
      return [];
    }
  }
  const rec = asRecord(parsed);
  const list = Array.isArray(rec?.questions) ? rec.questions : null;
  if (!list) return [];
  const out = [];
  for (const item of list) {
    const q = asRecord(item);
    if (!q) continue;
    const text = asString(q.question);
    if (!text) continue;
    const question = { id: asString(q.id) ?? String(out.length), question: text };
    const header = asString(q.header);
    if (header) question.header = header;
    if (Array.isArray(q.options)) {
      const options = [];
      for (const opt of q.options) {
        const o = asRecord(opt);
        const label = asString(o?.label);
        if (!label) continue;
        const description = asString(o?.description);
        options.push(description ? { label, description } : { label });
      }
      if (options.length) question.options = options;
    }
    const multi = q.multi_select === true || q.multiSelect === true;
    if (multi) question.multiSelect = true;
    out.push(question);
  }
  return out;
}
function parseAskedAnswers(text) {
  const trimmed = text.trim();
  if (!trimmed) return [];
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  const rec = asRecord(parsed);
  const list = Array.isArray(rec?.answers) ? rec.answers : null;
  if (!list) return [];
  const out = [];
  for (const item of list) {
    const a = asRecord(item);
    if (!a) continue;
    const id = asString(a.id);
    if (!id) continue;
    const selected = Array.isArray(a.selected) ? a.selected.map((v) => asString(v)).filter((v) => typeof v === "string" && v !== "") : [];
    const custom = asString(a.custom);
    const answer = { id, selected };
    if (custom && custom.trim()) answer.custom = custom;
    out.push(answer);
  }
  return out;
}
function latestAnswerStep(turn) {
  const last = turn.assistants[turn.assistants.length - 1];
  if (!last || last.step === void 0) return null;
  const hasReply = last.blocks.some((b) => {
    if (b.kind === "text") return b.md.trim() !== "";
    return b.kind === "reasoning" && b.text.trim() !== "";
  });
  if (!hasReply) return null;
  if (last.blocks.some((b) => b.kind === "tool")) return null;
  return last.step;
}
function argsToFields(rawArgs) {
  let parsed = rawArgs;
  if (typeof rawArgs === "string") {
    try {
      parsed = JSON.parse(rawArgs);
    } catch {
      return rawArgs.trim() ? [{ key: "", value: rawArgs }] : [];
    }
  }
  const rec = asRecord(parsed);
  if (!rec) return [];
  const fields = [];
  for (const [key, value] of Object.entries(rec)) {
    fields.push({ key, value: stringifyArg(value) });
  }
  return fields;
}
function stringifyArg(value) {
  if (typeof value === "string") return value;
  if (value === null || value === void 0) return String(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
var EXT_TYPE = {
  png: "PNG",
  jpg: "JPG",
  jpeg: "JPG",
  gif: "GIF",
  webp: "WEBP",
  svg: "SVG",
  bmp: "BMP",
  ico: "ICO",
  pdf: "PDF",
  doc: "DOC",
  docx: "DOCX",
  xls: "XLS",
  xlsx: "XLSX",
  ppt: "PPT",
  pptx: "PPTX",
  csv: "CSV",
  tsv: "TSV",
  json: "JSON",
  jsonl: "JSONL",
  xml: "XML",
  yaml: "YAML",
  yml: "YAML",
  txt: "TXT",
  md: "MD",
  html: "HTML",
  htm: "HTML",
  css: "CSS",
  scss: "SCSS",
  less: "LESS",
  js: "JS",
  mjs: "MJS",
  cjs: "CJS",
  ts: "TS",
  tsx: "TSX",
  jsx: "JSX",
  vue: "VUE",
  py: "PY",
  go: "GO",
  rs: "RS",
  java: "JAVA",
  kt: "KT",
  c: "C",
  h: "H",
  cpp: "CPP",
  hpp: "HPP",
  cs: "CS",
  rb: "RB",
  php: "PHP",
  sh: "SH",
  bash: "SH",
  zsh: "SH",
  ps1: "PS1",
  sql: "SQL",
  sqlite: "SQLITE",
  db: "DB",
  zip: "ZIP",
  gz: "GZ",
  tar: "TAR",
  rar: "RAR",
  "7z": "7Z",
  ipynb: "IPYNB",
  toml: "TOML",
  ini: "INI",
  log: "LOG",
  env: "ENV"
};
function fileType(name) {
  const base = name.split(/[\\/]/).pop() ?? name;
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "FILE";
  const ext = base.slice(dot + 1).toLowerCase();
  return EXT_TYPE[ext] ?? ext.toUpperCase().slice(0, 8);
}
function pruneEmptyTurns(turns) {
  const kept = turns.filter((t) => t.user !== null || t.assistants.some((m) => m.blocks.length > 0));
  return kept.map((t, i) => ({ ...t, index: i + 1 }));
}

// src/host/policy.ts
function presetInclude(preset) {
  switch (preset) {
    case "conversation":
      return {
        reasoning: false,
        retrieval: false,
        toolCalls: false,
        toolResults: false,
        toolArgumentChars: 0,
        toolResultChars: 0,
        files: false,
        fileBytes: false,
        deepResearch: false,
        modelMeta: false,
        modelDuration: false,
        finalAnswerOnly: true,
        foldProcess: false,
        images: true
      };
    case "process":
      return {
        reasoning: true,
        retrieval: true,
        toolCalls: true,
        // 过程档只给结果摘要，不给全文
        toolResults: false,
        toolArgumentChars: 200,
        toolResultChars: 400,
        files: true,
        fileBytes: false,
        deepResearch: true,
        modelMeta: false,
        modelDuration: false,
        finalAnswerOnly: false,
        foldProcess: false,
        images: true
      };
    case "full":
      return {
        reasoning: true,
        retrieval: true,
        toolCalls: true,
        toolResults: true,
        toolArgumentChars: 0,
        toolResultChars: 0,
        files: true,
        fileBytes: false,
        deepResearch: true,
        modelMeta: true,
        modelDuration: true,
        finalAnswerOnly: false,
        foldProcess: true,
        images: true
      };
  }
}
function normalizeInclude(include) {
  return {
    ...include,
    fileBytes: false,
    images: include.files,
    modelDuration: include.modelMeta
  };
}
function shareOptions(preset, overrides = {}) {
  const include = normalizeInclude({ ...presetInclude(preset), ...overrides.include ?? {} });
  if (presetInclude(preset).finalAnswerOnly) include.finalAnswerOnly = true;
  return { preset, turns: null, redact: true, ...overrides, include };
}
function applySharePolicy(model, options) {
  const include = normalizeInclude(options.include);
  const stats = { messages: 0, messagesDropped: 0, blocksDropped: {}, truncated: 0 };
  const wanted = options.turns === null ? null : new Set(options.turns);
  const turns = [];
  for (const turn of model.turns) {
    if (wanted && !wanted.has(turn.index)) {
      countDropped(stats, "turn", turn.user ? 1 + turn.assistants.length : turn.assistants.length);
      continue;
    }
    const user = turn.user ? pruneMessage(turn.user, include, stats) : null;
    if (turn.user && !user) countDropped(stats, "message", 1);
    if (user) stats.messages += 1;
    const assistants = [];
    for (const msg of turn.assistants) {
      const pruned = pruneMessage(msg, include, stats);
      if (!pruned) {
        countDropped(stats, "message", 1);
        continue;
      }
      assistants.push(pruned);
      stats.messages += 1;
    }
    if (!user && !assistants.length) {
      turns.push({ ...turn, user: null, assistants: [] });
      continue;
    }
    turns.push({ ...turn, user, assistants });
  }
  const keptTurns = turns.filter((t) => t.user !== null || t.assistants.length > 0);
  const renumbered = keptTurns.map((t, i) => ({ ...t, index: i + 1 }));
  stats.messagesDropped = countMessages(model) - stats.messages;
  return {
    model: { ...model, turns: renumbered, dropped: model.dropped },
    stats
  };
}
function pruneMessage(msg, include, stats) {
  const blocks = [];
  for (const block of msg.blocks) {
    const kept = pruneBlock(block, include, stats);
    if (kept === null) {
      countDropped(stats, block.kind, 1);
      continue;
    }
    blocks.push(kept);
  }
  if (!blocks.length) return null;
  const out = { ...msg, blocks };
  if (!include.modelMeta) delete out.model;
  return out;
}
function pruneBlock(block, include, stats) {
  switch (block.kind) {
    case "text":
      return block.md.trim() ? block : null;
    case "reasoning":
      return include.reasoning ? block : null;
    case "retrieval":
      return include.retrieval ? block : null;
    case "files":
      return include.files ? { kind: "files", files: block.files } : null;
    case "images":
      return include.images ? block : null;
    case "deliverables":
      return block;
    case "changes":
      return block;
    case "research":
      return include.deepResearch ? block : null;
    case "tool": {
      const base = { ...block };
      if (block.questions?.length) return base;
      if (!include.toolCalls) return null;
      const out = { ...base };
      if (block.args !== void 0) {
        const cut = clip(block.args, include.toolArgumentChars);
        out.args = cut.text;
        if (cut.truncated) stats.truncated += 1;
      }
      if (block.argsFields?.length) {
        out.argsFields = block.argsFields.map((f) => ({
          key: f.key,
          value: clip(f.value, include.toolArgumentChars).text
        }));
      }
      if (block.result !== void 0) {
        if (include.toolResults) {
          const cut = clip(block.result, include.toolResultChars);
          out.result = cut.text;
          if (cut.truncated) {
            out.truncated = true;
            stats.truncated += 1;
          }
        } else {
          out.result = summarize(block.result);
        }
      }
      return out;
    }
  }
}
function clip(text, maxChars) {
  if (maxChars <= 0 || text.length <= maxChars) return { text, truncated: false };
  return { text: text.slice(0, maxChars), truncated: true };
}
function summarize(text) {
  const lines = text ? text.split("\n").length : 0;
  const firstLine2 = text.split("\n").find((l) => l.trim())?.trim() ?? "";
  const head = firstLine2.length > 120 ? `${firstLine2.slice(0, 120)}\u2026` : firstLine2;
  return lines > 1 ? `${head}\uFF08\u5171 ${lines} \u884C / ${text.length} \u5B57\u7B26\uFF09` : head;
}
function countDropped(stats, kind, n) {
  stats.blocksDropped[kind] = (stats.blocksDropped[kind] ?? 0) + n;
}
function countMessages(model) {
  let n = 0;
  for (const turn of model.turns) n += (turn.user ? 1 : 0) + turn.assistants.length;
  return n;
}

// src/host/redact.ts
var HASH_TAG = "#";
function fnv1aHex(input) {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}
var LONG_HEX = /(?<![0-9a-zA-Z])(?:[0-9a-fA-F]{32,})(?![0-9a-zA-Z])/g;
var RULES = [
  // ---- 私钥块：必须最先，否则块内的 base64 会被别的规则切碎 ----
  {
    name: "private-key",
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    enabled: () => true
  },
  // ---- Authorization 头 ----
  { name: "authorization", re: /\b(Authorization\s*:\s*)((?:Bearer|Basic|Token)\s+[^\s"'\\]+)/gi, enabled: () => true },
  { name: "bearer", re: /\b(Bearer\s+)([A-Za-z0-9._~+/-]{12,}=*)/g, enabled: () => true },
  // ---- 各类 API Key ----
  { name: "openai-key", re: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}/g, enabled: () => true },
  { name: "anthropic-key", re: /\bsk-ant-[A-Za-z0-9_-]{16,}/g, enabled: () => true },
  { name: "github-pat", re: /\bgh[pousr]_[A-Za-z0-9]{20,}/g, enabled: () => true },
  { name: "aws-key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, enabled: () => true },
  { name: "google-key", re: /\bAIza[0-9A-Za-z_-]{30,}/g, enabled: () => true },
  { name: "slack-token", re: /\bxox[baprs]-[0-9A-Za-z-]{10,}/g, enabled: () => true },
  { name: "jwt", re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, enabled: () => true },
  // ---- 数据库 URL 中的凭证 ----
  {
    name: "db-url-credential",
    re: /\b((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|amqp|mssql):\/\/)[^\s:/@]+:[^\s@/]+@/gi,
    enabled: () => true
  },
  // ---- 长 hex（凭证常见形态）----
  { name: "long-hex", re: LONG_HEX, enabled: () => true },
  // ---- 邮箱 ----
  {
    name: "email",
    re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    enabled: (o) => o.email
  },
  // ---- 内网 IP（10/8、172.16/12、192.168/16、127/8、169.254/16）----
  {
    name: "internal-ip",
    re: /\b(?:10\.\d{1,3}|127\.\d{1,3}|192\.168|169\.254|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/g,
    enabled: (o) => o.internalIp
  }
];
var ABS_PATH = /(?<![\w:/\\])(?:\/(?:home|Users|root|private\/var)\/[^\s"'`<>()[\],;|]*|[A-Za-z]:\\Users\\[^\s"'`<>()[\],;|]*)/g;
function record(hits, name) {
  hits[name] = (hits[name] ?? 0) + 1;
}
function redactText(text, options = {}, hits) {
  const opts = {
    mode: options.mode ?? "mask",
    internalIp: options.internalIp ?? true,
    email: options.email ?? true,
    stripAbsolutePaths: options.stripAbsolutePaths ?? true
  };
  const bucket = hits ?? {};
  const mark = (value) => opts.mode === "mask-hash" ? `${HASH_TAG}${fnv1aHex(value)}` : "[REDACTED]";
  let out = text;
  for (const rule of RULES) {
    if (!rule.enabled(opts)) continue;
    out = out.replace(rule.re, (match, ...groups) => {
      const g1 = typeof groups[0] === "string" ? groups[0] : void 0;
      const g2 = typeof groups[1] === "string" ? groups[1] : void 0;
      record(bucket, rule.name);
      if (g1 !== void 0 && g2 !== void 0) {
        return g1 + mark(g2);
      }
      return mark(match);
    });
  }
  if (opts.stripAbsolutePaths) {
    out = out.replace(ABS_PATH, (match) => {
      record(bucket, "absolute-path");
      const base = match.split(/[\\/]/).filter(Boolean).pop() ?? match;
      return `\u2026/${base}`;
    });
  }
  return out;
}
function redact(model, options = {}) {
  const hits = {};
  const turns = model.turns.map((turn) => {
    const user = turn.user ? redactMessage(turn.user, options, hits) : null;
    const assistants = turn.assistants.map((m) => redactMessage(m, options, hits));
    return { ...turn, user, assistants };
  });
  const total = Object.values(hits).reduce((a, b) => a + b, 0);
  return {
    model: { ...model, turns },
    stats: { hits, total, mode: options.mode ?? "mask" }
  };
}
function redactMessage(msg, options, hits) {
  return { ...msg, blocks: msg.blocks.map((b) => redactBlock(b, options, hits)) };
}
function redactBlock(block, options, hits) {
  switch (block.kind) {
    case "text":
      return { ...block, md: redactText(block.md, options, hits) };
    case "reasoning":
      return { ...block, text: redactText(block.text, options, hits) };
    case "research":
      return {
        ...block,
        title: redactText(block.title, options, hits),
        text: redactText(block.text, options, hits)
      };
    case "retrieval": {
      const items = block.items.map((it) => {
        const next = { title: redactText(it.title, options, hits) };
        if (it.snippet !== void 0) next.snippet = redactText(it.snippet, options, hits);
        if (it.site !== void 0) next.site = redactText(it.site, options, hits);
        if (it.url !== void 0) next.url = it.url;
        return next;
      });
      const out = { kind: "retrieval", items };
      if (block.query !== void 0) out.query = redactText(block.query, options, hits);
      if (block.raw !== void 0) out.raw = redactText(block.raw, options, hits);
      return out;
    }
    case "files":
      return {
        kind: "files",
        files: block.files.map((f) => ({ ...f, name: redactText(f.name, options, hits) }))
      };
    case "images":
      return {
        ...block,
        images: block.images.map((img) => img.name === void 0 ? img : { ...img, name: redactText(img.name, options, hits) })
      };
    case "deliverables":
      return {
        ...block,
        files: block.files.map((f) => {
          const next = { ...f, path: redactText(f.path, options, hits) };
          if (f.description !== void 0) next.description = redactText(f.description, options, hits);
          return next;
        })
      };
    case "changes":
      return {
        ...block,
        files: block.files.map((f) => ({
          ...f,
          path: redactText(f.path, options, hits),
          display: redactText(f.display, options, hits)
        }))
      };
    case "tool": {
      const out = { ...block };
      if (block.args !== void 0) out.args = redactText(block.args, options, hits);
      if (block.argsFields) {
        out.argsFields = block.argsFields.map((f) => ({ key: f.key, value: redactText(f.value, options, hits) }));
      }
      if (block.result !== void 0) out.result = redactText(block.result, options, hits);
      return out;
    }
  }
}

// src/host/highlight.ts
var LANG_LABEL = {
  js: "JavaScript",
  javascript: "JavaScript",
  mjs: "JavaScript",
  cjs: "JavaScript",
  jsx: "JSX",
  ts: "TypeScript",
  typescript: "TypeScript",
  tsx: "TSX",
  py: "Python",
  python: "Python",
  json: "JSON",
  jsonc: "JSON",
  json5: "JSON",
  bash: "Bash",
  sh: "Shell",
  shell: "Shell",
  zsh: "Shell",
  console: "Console",
  html: "HTML",
  xml: "XML",
  svg: "SVG",
  css: "CSS",
  scss: "SCSS",
  less: "Less",
  go: "Go",
  golang: "Go",
  rust: "Rust",
  rs: "Rust",
  java: "Java",
  kotlin: "Kotlin",
  kt: "Kotlin",
  c: "C",
  h: "C",
  cpp: "C++",
  "c++": "C++",
  hpp: "C++",
  cs: "C#",
  csharp: "C#",
  rb: "Ruby",
  ruby: "Ruby",
  php: "PHP",
  swift: "Swift",
  sql: "SQL",
  yaml: "YAML",
  yml: "YAML",
  toml: "TOML",
  ini: "INI",
  md: "Markdown",
  markdown: "Markdown",
  diff: "Diff",
  patch: "Diff",
  dockerfile: "Dockerfile",
  docker: "Dockerfile",
  makefile: "Makefile",
  make: "Makefile",
  lua: "Lua",
  perl: "Perl",
  r: "R",
  scala: "Scala",
  dart: "Dart",
  vue: "Vue",
  svelte: "Svelte",
  text: "Text",
  txt: "Text",
  plain: "Text",
  plaintext: "Text",
  log: "Log",
  powershell: "PowerShell",
  ps1: "PowerShell",
  psm1: "PowerShell",
  bat: "Batch",
  cmd: "Batch"
};
var KEYWORDS = {
  c: `auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while _Bool _Complex _Imaginary`.split(" "),
  cpp: `alignas alignof and and_eq asm auto bitand bitor bool break case catch char char16_t char32_t class compl const constexpr const_cast continue decltype default delete do double dynamic_cast else enum explicit export extern false float for friend goto if inline int long mutable namespace new noexcept not not_eq nullptr operator or or_eq private protected public register reinterpret_cast return short signed sizeof static static_assert static_cast struct switch template this throw true try typedef typeid typename union unsigned using virtual void volatile wchar_t while xor xor_eq override final`.split(" "),
  js: `async await break case catch class const continue debugger default delete do else export extends false finally for from function get if implements import in instanceof interface let new null of return set static super switch this throw true try typeof undefined var void while with yield`.split(" "),
  ts: `abstract any as asserts async await bigint boolean break case catch class const constructor continue declare default delete do else enum export extends false finally for from function get global if implements import in infer instanceof interface is keyof let namespace never new null number object of override private protected public readonly record return satisfies set static string super switch symbol this throw true try type typeof undefined unique unknown var void while yield`.split(" "),
  py: `and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield match case self`.split(" "),
  go: `break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var nil true false iota`.split(" "),
  rust: `as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while`.split(" "),
  java: `abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while var record sealed permits yield true false null`.split(" "),
  sh: `if then else elif fi for while until do done case esac function in select return exit local export readonly declare unset shift source eval exec trap set echo cd`.split(" "),
  sql: `select from where insert into values update set delete create table alter drop index view join left right inner outer full on group by order having limit offset union all distinct as and or not null is in like between exists case when then else end primary key foreign references default constraint unique check begin commit rollback transaction`.split(" "),
  css: `important media supports keyframes font-face import charset`.split(" "),
  ruby: `alias and begin break case class def defined do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield`.split(" "),
  php: `abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile eval exit extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new null or print private protected public readonly require require_once return static switch throw trait true false try unset use var while xor yield`.split(" "),
  lua: `and break do else elseif end false for function goto if in local nil not or repeat return then true until while`.split(" "),
  r: `if else repeat while function for in next break TRUE FALSE NULL Inf NaN NA`.split(" "),
  kotlin: `as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while by catch constructor delegate dynamic field file finally get import init param property receiver set setparam where actual abstract annotation companion const crossinline data enum expect external final infix inline inner internal lateinit noinline open operator out override private protected public reified sealed suspend tailrec vararg`.split(" "),
  swift: `associatedtype class deinit enum extension fileprivate func import init inout internal let open operator private protocol public static struct subscript typealias var break case continue default defer do else fallthrough for guard if in repeat return switch where while as catch false is nil rethrows super self Self throw throws true try`.split(" "),
  dart: `abstract as assert async await break case catch class const continue covariant default deferred do dynamic else enum export extends extension external factory false final finally for Function get hide if implements import in interface is late library mixin new null on operator part required rethrow return set show static super switch sync this throw true try typedef var void while with yield`.split(" "),
  diff: []
};
var FAMILY = {
  js: "js",
  javascript: "js",
  mjs: "js",
  cjs: "js",
  jsx: "js",
  ts: "ts",
  typescript: "ts",
  tsx: "ts",
  py: "py",
  python: "py",
  go: "go",
  golang: "go",
  rust: "rust",
  rs: "rust",
  java: "java",
  kotlin: "kotlin",
  kt: "kotlin",
  c: "c",
  h: "c",
  cpp: "cpp",
  "c++": "cpp",
  hpp: "cpp",
  cc: "cpp",
  cs: "java",
  csharp: "java",
  rb: "ruby",
  ruby: "ruby",
  php: "php",
  swift: "swift",
  dart: "dart",
  sh: "sh",
  bash: "sh",
  shell: "sh",
  zsh: "sh",
  console: "sh",
  sql: "sql",
  css: "css",
  scss: "css",
  less: "css",
  lua: "lua",
  r: "r"
};
var STRING_LANGS = /* @__PURE__ */ new Set(["js", "ts", "py", "go", "rust", "java", "kotlin", "c", "cpp", "ruby", "php", "swift", "dart", "lua", "r", "sh", "css"]);
var Out = class {
  parts = [];
  push(text) {
    this.parts.push(text);
  }
  text(raw) {
    this.parts.push(esc(raw));
  }
  span(cls, raw) {
    if (!raw) return;
    this.parts.push(`<span class="tok-${cls}">${esc(raw)}</span>`);
  }
  toString() {
    return this.parts.join("");
  }
};
function highlightCode(code, lang) {
  const key = lang.toLowerCase().replace(/^language-/, "");
  if (!key) return esc(code);
  if (key === "diff" || key === "patch") return highlightDiff(code);
  if (key === "html" || key === "xml" || key === "svg" || key === "vue" || key === "svelte") return highlightMarkup(code);
  if (key === "json" || key === "jsonc" || key === "json5") return highlightJson(code);
  if (key === "yaml" || key === "yml" || key === "toml" || key === "ini") return highlightKeyValue(code);
  if (key === "md" || key === "markdown") return esc(code);
  const family = FAMILY[key];
  if (!family) return esc(code);
  return highlightGeneric(code, family, key);
}
function highlightDiff(code) {
  const out = new Out();
  for (const line of code.split("\n")) {
    const cls = line.startsWith("+++") || line.startsWith("---") ? "diff-meta" : line.startsWith("+") ? "diff-add" : line.startsWith("-") ? "diff-del" : line.startsWith("@@") ? "diff-hunk" : "";
    if (cls) out.span(cls, line);
    else out.text(line);
    out.push("\n");
  }
  const html = out.toString();
  return html.endsWith("\n") ? html.slice(0, -1) : html;
}
function highlightMarkup(code) {
  const out = new Out();
  const re = /(<!--[\s\S]*?-->)|(<\/?)([A-Za-z][\w:.-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)(\s*\/?>)|([^<]+)/g;
  let m;
  let consumed = 0;
  while ((m = re.exec(code)) !== null) {
    if (m.index > consumed) out.text(code.slice(consumed, m.index));
    consumed = m.index + m[0].length;
    if (m[1]) {
      out.span("comment", m[1]);
    } else if (m[2]) {
      out.span("punct", m[2]);
      out.span("tag", m[3] ?? "");
      const attrs = m[4] ?? "";
      const attrRe = /([^\s=]+)(\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)/g;
      let a;
      let ac = 0;
      while ((a = attrRe.exec(attrs)) !== null) {
        if (a.index > ac) out.text(attrs.slice(ac, a.index));
        ac = a.index + a[0].length;
        out.span("attr", a[1] ?? "");
        out.span("punct", a[2] ?? "");
        out.span("string", a[3] ?? "");
      }
      if (ac < attrs.length) out.text(attrs.slice(ac));
      out.span("punct", m[5] ?? "");
    } else if (m[6]) {
      out.text(m[6]);
    }
  }
  if (consumed < code.length) out.text(code.slice(consumed));
  return out.toString();
}
function highlightJson(code) {
  const out = new Out();
  const re = /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|\b(true|false|null)\b|([{}[\],:])|(\s+)|([^\s{}[\],:"]+)/g;
  let m;
  let consumed = 0;
  while ((m = re.exec(code)) !== null) {
    if (m.index > consumed) out.text(code.slice(consumed, m.index));
    consumed = m.index + m[0].length;
    if (m[1]) {
      if (m[2]) {
        out.span("key", m[1]);
        out.span("punct", m[2]);
      } else {
        out.span("string", m[1]);
      }
    } else if (m[3]) out.span("number", m[3]);
    else if (m[4]) out.span("keyword", m[4]);
    else if (m[5]) out.span("punct", m[5]);
    else if (m[6]) out.text(m[6]);
    else if (m[7]) out.span("comment", m[7]);
  }
  if (consumed < code.length) out.text(code.slice(consumed));
  return out.toString();
}
function highlightKeyValue(code) {
  const out = new Out();
  for (const line of code.split("\n")) {
    const hash = /^(\s*#.*)$/.exec(line);
    const kv = /^(\s*)([\w.$-]+)(\s*[:=]\s*)(.*)$/.exec(line);
    const dash = /^(\s*-\s)(.*)$/.exec(line);
    if (hash) {
      out.span("comment", hash[1] ?? "");
    } else if (dash && !line.includes(":")) {
      out.span("punct", dash[1] ?? "");
      out.text(dash[2] ?? "");
    } else if (kv) {
      out.text(kv[1] ?? "");
      out.span("key", kv[2] ?? "");
      out.span("punct", kv[3] ?? "");
      const value = kv[4] ?? "";
      if (/^["'].*["']$/.test(value)) out.span("string", value);
      else if (/^-?\d+(\.\d+)?$/.test(value)) out.span("number", value);
      else if (/^(true|false|null|yes|no)$/i.test(value)) out.span("keyword", value);
      else out.text(value);
    } else {
      out.text(line);
    }
    out.push("\n");
  }
  const html = out.toString();
  return html.endsWith("\n") ? html.slice(0, -1) : html;
}
function highlightGeneric(code, family, langKey) {
  const keywords = new Set(KEYWORDS[family] ?? []);
  const out = new Out();
  const hasString = STRING_LANGS.has(family);
  const lineComment = family === "py" || family === "sh" || family === "r" || family === "ruby" ? "#" : family === "sql" || family === "lua" ? "--" : "//";
  const blockComment = family === "sql" || family === "lua" ? null : ["/*", "*/"];
  const hashCommentOnly = family === "py" || family === "r" || family === "sh" || family === "ruby";
  let i = 0;
  while (i < code.length) {
    const ch = code[i] ?? "";
    const rest = code.slice(i, i + 2);
    if (rest.startsWith(lineComment) && !(hashCommentOnly && ch === "#" && i > 0 && /[\w$]/.test(code[i - 1] ?? ""))) {
      const nl = code.indexOf("\n", i);
      const end = nl === -1 ? code.length : nl;
      out.span("comment", code.slice(i, end));
      i = end;
      continue;
    }
    if (blockComment && rest.startsWith(blockComment[0])) {
      const close = code.indexOf(blockComment[1], i + 2);
      const end = close === -1 ? code.length : close + 2;
      out.span("comment", code.slice(i, end));
      i = end;
      continue;
    }
    if (hasString && (ch === '"' || ch === "'" || ch === "`" && (family === "js" || family === "ts"))) {
      let j = i + 1;
      while (j < code.length) {
        const c = code[j];
        if (c === "\\") {
          j += 2;
          continue;
        }
        if (c === ch) {
          j++;
          break;
        }
        if (c === "\n" && ch !== "`") break;
        j++;
      }
      out.span("string", code.slice(i, j));
      i = j;
      continue;
    }
    if (family === "py" && rest === '"""') {
      const close = code.indexOf('"""', i + 3);
      const end = close === -1 ? code.length : close + 3;
      out.span("string", code.slice(i, end));
      i = end;
      continue;
    }
    if (ch === "#" && (family === "rust" || family === "c" || family === "cpp" || family === "ts" || family === "css")) {
      const m = /^#[A-Za-z_][\w-]*/.exec(code.slice(i));
      if (m) {
        out.span("meta", m[0]);
        i += m[0].length;
        continue;
      }
    }
    if (/[0-9]/.test(ch) && !/[\w$]/.test(code[i - 1] ?? "")) {
      const m = /^(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)n?/.exec(code.slice(i));
      if (m) {
        out.span("number", m[0]);
        i += m[0].length;
        continue;
      }
    }
    if (/[A-Za-z_$\u00a0-\uffff]/.test(ch)) {
      const m = /^[A-Za-z0-9_$\u00a0-\uffff]+/.exec(code.slice(i));
      if (m) {
        const word = m[0];
        const after = code.slice(i + word.length).match(/^\s*\(/)?.[0];
        if (keywords.has(word)) out.span("keyword", word);
        else if (family === "css" && word.startsWith("@")) out.span("meta", word);
        else if (family === "sh" && (word === "echo" || word === "cd" || word === "export")) out.span("keyword", word);
        else if (after && !["if", "for", "while"].includes(word)) out.span("fn", word);
        else out.text(word);
        i += word.length;
        continue;
      }
    }
    out.text(ch);
    i++;
  }
  void langKey;
  return out.toString();
}

// src/host/md.ts
function esc(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function safeHref(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^#[A-Za-z0-9_-]+$/.test(trimmed)) return trimmed;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return null;
  const scheme = trimmed.slice(0, trimmed.indexOf(":")).toLowerCase();
  if (scheme === "http" || scheme === "https" || scheme === "mailto") return trimmed;
  return null;
}
function renderMarkdown(source, options = {}) {
  const opts = {
    tables: options.tables ?? true,
    markExternalLinks: options.markExternalLinks ?? true
  };
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = /^(\s*)(`{3,}|~{3,})\s*([^\s`]*)\s*$/.exec(line);
    if (fence) {
      const indent = fence[1] ?? "";
      const marker = fence[2] ?? "```";
      const lang = (fence[3] ?? "").toLowerCase();
      const body = [];
      i++;
      const closeRe = new RegExp(`^\\s*${marker[0] === "`" ? "`" : "~"}{${marker.length},}\\s*$`);
      while (i < lines.length && !closeRe.test(lines[i] ?? "")) {
        const raw = lines[i] ?? "";
        body.push(indent ? raw.slice(Math.min(indent.length, raw.length - raw.trimStart().length)) : raw);
        i++;
      }
      i++;
      out.push(renderCodeBlock(body.join("\n"), lang));
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = (heading[1] ?? "#").length;
      out.push(`<h${level}>${inline(heading[2] ?? "", opts)}</h${level}>`);
      i++;
      continue;
    }
    if (/^\s{0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(line)) {
      out.push("<hr>");
      i++;
      continue;
    }
    if (/^\s{0,3}>/.test(line)) {
      const quote = [];
      while (i < lines.length && /^\s{0,3}>/.test(lines[i] ?? "")) {
        quote.push((lines[i] ?? "").replace(/^\s{0,3}>\s?/, ""));
        i++;
      }
      out.push(`<blockquote>${renderMarkdown(quote.join("\n"), opts)}</blockquote>`);
      continue;
    }
    if (opts.tables) {
      const table = tryTable(lines, i, opts);
      if (table) {
        out.push(table.html);
        i = table.next;
        continue;
      }
    }
    const listMatch = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(line);
    if (listMatch) {
      const list = parseList(lines, i, opts);
      out.push(list.html);
      i = list.next;
      continue;
    }
    const para = [];
    while (i < lines.length) {
      const cur = lines[i] ?? "";
      if (!cur.trim()) break;
      if (/^(\s*)(`{3,}|~{3,})/.test(cur)) break;
      if (/^(#{1,6})\s+/.test(cur)) break;
      if (/^\s{0,3}>/.test(cur)) break;
      if (/^(\s*)([-*+]|\d{1,9}[.)])\s+/.test(cur)) break;
      if (/^\s{0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(cur)) break;
      if (opts.tables && i + 1 < lines.length && isTableHeaderRow(cur, lines[i + 1] ?? "")) break;
      para.push(cur);
      i++;
    }
    if (para.length) {
      out.push(`<p>${para.map((l) => inline(l, opts)).join("<br>")}</p>`);
    }
  }
  return out.join("\n");
}
function renderCodeBlock(code, lang) {
  const label = LANG_LABEL[lang] ?? (lang ? lang.toUpperCase() : "TEXT");
  const body = lang ? highlightCode(code, lang) : esc(code);
  const cls = lang ? ` class="language-${esc(lang)}"` : "";
  return `<div class="code-block"><div class="code-banner"><span class="code-lang">${esc(label)}</span></div><pre${cls}><code${cls}>${body}</code></pre></div>`;
}
function readListMark(line) {
  const m = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(line);
  if (!m) return null;
  const indent = (m[1] ?? "").replace(/\t/g, "    ").length;
  const token = m[2] ?? "-";
  const ordered = /^\d/.test(token);
  return {
    indent,
    ordered,
    start: ordered ? Number.parseInt(token, 10) : 1,
    text: m[3] ?? ""
  };
}
function parseList(lines, start, opts) {
  const first = readListMark(lines[start] ?? "");
  if (!first) return { html: "", next: start + 1 };
  const baseIndent = first.indent;
  const ordered = first.ordered;
  const items = [];
  let i = start;
  let current = [];
  const flush = () => {
    if (current.length) items.push(current.join("\n"));
    current = [];
  };
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const mark = readListMark(line);
    if (mark && mark.indent <= baseIndent && mark.ordered === ordered && mark.indent === baseIndent) {
      flush();
      current.push(mark.text);
      i++;
      continue;
    }
    if (!line.trim()) {
      const ahead = peekNextMeaningful(lines, i + 1);
      if (ahead === null) {
        i++;
        break;
      }
      const nextMark = readListMark(lines[ahead] ?? "");
      if (nextMark && nextMark.indent >= baseIndent) {
        current.push("");
        i++;
        continue;
      }
      break;
    }
    if (/^\s+/.test(line) || mark && mark.indent > baseIndent) {
      current.push(line);
      i++;
      continue;
    }
    if (current.length) {
      current.push(line);
      i++;
      continue;
    }
    break;
  }
  flush();
  const rendered = items.map((raw) => {
    const [head, ...rest] = raw.split("\n");
    let text = head ?? "";
    let task = "";
    const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(text);
    if (taskMatch) {
      task = `<span class="task-box${taskMatch[1] === " " ? "" : " task-done"}" aria-hidden="true"></span>`;
      text = taskMatch[2] ?? "";
    }
    const tail = rest.length ? renderMarkdown(rest.join("\n"), opts) : "";
    return `<li>${task}${inline(text, opts)}${tail}</li>`;
  });
  const tag = ordered ? "ol" : "ul";
  const startAttr = ordered && first.start !== 1 ? ` start="${first.start}"` : "";
  return { html: `<${tag}${startAttr}>${rendered.join("")}</${tag}>`, next: i };
}
function peekNextMeaningful(lines, from) {
  for (let k = from; k < lines.length; k++) {
    if ((lines[k] ?? "").trim()) return k;
  }
  return null;
}
function splitRow(line) {
  const cells = [];
  let buf = "";
  let inCode = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] ?? "";
    if (ch === "\\" && line[i + 1] === "|") {
      buf += "|";
      i++;
      continue;
    }
    if (ch === "`") inCode = !inCode;
    if (ch === "|" && !inCode) {
      cells.push(buf);
      buf = "";
      continue;
    }
    buf += ch;
  }
  cells.push(buf);
  const trimmed = line.trim();
  if (trimmed.startsWith("|")) cells.shift();
  if (trimmed.endsWith("|") && cells.length) cells.pop();
  return cells.map((c) => c.trim());
}
function isTableHeaderRow(headerLine, sepLine) {
  if (!headerLine.includes("|")) return false;
  const sep = sepLine.trim();
  if (!/^\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)*\|?$/.test(sep)) return false;
  const cols = splitRow(headerLine).length;
  return cols > 0 && splitRow(sepLine.replace(/^\|/, "").replace(/\|$/, "")).length === cols;
}
function parseAlign(sepLine) {
  return splitRow(sepLine).map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    if (left) return "left";
    return null;
  });
}
function tryTable(lines, start, opts) {
  const headerLine = lines[start] ?? "";
  const sepLine = lines[start + 1] ?? "";
  if (!isTableHeaderRow(headerLine, sepLine)) return null;
  const headers = splitRow(headerLine);
  const aligns = parseAlign(sepLine);
  const rows = [];
  let i = start + 2;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (!line.trim() || !line.includes("|")) break;
    rows.push(splitRow(line));
    i++;
  }
  const alignAttr = (idx) => {
    const a = aligns[idx];
    return a ? ` style="text-align:${a}"` : "";
  };
  const head = `<tr>${headers.map((h, idx) => `<th${alignAttr(idx)}>${inline(h, opts)}</th>`).join("")}</tr>`;
  const body = rows.map((row) => {
    const cells = headers.map((_, idx) => `<td${alignAttr(idx)}>${inline(row[idx] ?? "", opts)}</td>`);
    return `<tr>${cells.join("")}</tr>`;
  }).join("");
  return {
    html: `<div class="table-wrap"><table><thead>${head}</thead><tbody>${body}</tbody></table></div>`,
    next: i
  };
}
function inline(text, opts) {
  const codes = [];
  const PLACEHOLDER = "\0C";
  let work = text.replace(/(`+)([\s\S]*?)\1/g, (_m, _ticks, body) => {
    const idx = codes.length;
    codes.push(`<code>${esc(body.replace(/^ | $/g, ""))}</code>`);
    return `${PLACEHOLDER}${idx}\0`;
  });
  work = esc(work);
  work = work.replace(
    /\[([^\]]*)\]\((?:&lt;)?([^)\s]+?)(?:&gt;)?(?:\s+&quot;([^&]*)&quot;)?\)/g,
    (_m, label, href, title) => {
      const decodedHref = href.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
      const safe = safeHref(decodedHref);
      if (!safe) return label;
      const isExternal = /^https?:/i.test(safe);
      const cls = isExternal && opts.markExternalLinks ? ' class="ext"' : "";
      const titleAttr = title ? ` title="${title}"` : "";
      const rel = isExternal ? ' rel="noopener noreferrer"' : "";
      const target = isExternal ? ' target="_blank"' : "";
      return `<a href="${esc(safe)}"${cls}${titleAttr}${rel}${target}>${label}</a>`;
    }
  );
  work = work.replace(/&lt;(https?:\/\/[^\s&]+)&gt;/g, (_m, url) => {
    const safe = safeHref(url);
    if (!safe) return `&lt;${url}&gt;`;
    return `<a href="${esc(safe)}" class="ext" rel="noopener noreferrer" target="_blank">${url}</a>`;
  });
  work = work.replace(/\*\*\*([^*]+)\*\*\*/g, "<strong><em>$1</em></strong>");
  work = work.replace(/(^|[^\w*])\*\*([^*]+)\*\*/g, "$1<strong>$2</strong>");
  work = work.replace(/(^|[^\w*])__([^_]+)__/g, "$1<strong>$2</strong>");
  work = work.replace(/(^|[^\w*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  work = work.replace(/(^|[^\w_])_([^_\n]+)_(?![\w])/g, "$1<em>$2</em>");
  work = work.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  work = work.replace(new RegExp(`${PLACEHOLDER}(\\d+)\\u0000`, "g"), (_m, idx) => codes[Number(idx)] ?? "");
  return work;
}

// src/host/tokens.generated.ts
var TOKENS = {
  "bg-base": { light: "#fff", dark: "#151517" },
  "bg-layer-1": { light: "#fff", dark: "#232324" },
  "bg-layer-2": { light: "#fff", dark: "#2c2c2e" },
  "bg-layer-3": { light: "#fff", dark: "#353638" },
  "bg-overlay": { light: "#e9ecf2", dark: "#61666b" },
  "border-l1": { light: "#0000000a", dark: "#ffffff0f" },
  "border-l2": { light: "#0000001a", dark: "#ffffff1f" },
  "border-l3": { light: "#0000001f", dark: "#ffffff29" },
  "border-l4": { light: "#00000029", dark: "#fff3" },
  "label-primary": { light: "#0f1115", dark: "#f9fafb" },
  "label-secondary": { light: "#61666b", dark: "#cfd3d6" },
  "label-tertiary": { light: "#81858c", dark: "#adb2b8" },
  "label-caption": { light: "#adb2b8", dark: "#81858c" },
  "label-on-color": { light: "#fff", dark: "#fff" },
  "brand-text": { light: "#0f1115", dark: "#f9fafb" },
  "link": { light: "#4176e6", dark: "#7aaaff" },
  "markdown-code-block": { light: "#f9fafb", dark: "#1b1b1c" },
  "markdown-code-block-banner": { light: "#f9fafb", dark: "#2c2c2e" },
  "markdown-inline-code": { light: "#fafafa", dark: "#292929" },
  "markdown-tag": { light: "#f1f3f5", dark: "#2c2c2e" },
  "markdown-citation": { light: "#ebeef2", dark: "#353638" },
  "state-success-primary": { light: "#22c55e", dark: "#22c55e" },
  "state-error-primary": { light: "#ec1313", dark: "#f25a5a" },
  "state-warn-primary": { light: "#f59e0b", dark: "#f59e0b" },
  "state-done-primary": { light: "#7c3aed", dark: "#a78bfa" },
  "interactive-bg-hover": { light: "#2631480f", dark: "#ffffff14" },
  "button-primary-fill": { light: "#0f1115", dark: "#f9fafb" },
  "button-primary-hover": { light: "#43454a", dark: "#ebeef2" },
  "bg-mask-2": { light: "#0000001f", dark: "#0003" },
  "bg-skeleton": { light: "#0000000a", dark: "#ffffff14" },
  "tooltip-bg": { light: "#2c2c2e", dark: "#43454a" },
  "tooltip-label": { light: "#fff", dark: "#fff" },
  "toast-bg": { light: "#353638", dark: "#43454a" },
  "toast-label": { light: "#fff", dark: "#fff" },
  "bubble": { light: "#edf3fe", dark: "#2c2c2e" },
  "bubble_highlight": { light: "#d3e2ff", dark: "#43454a" },
  "input_major": { light: "#fff", dark: "#2c2c2e" },
  "tip": { light: "#f5f6f7", dark: "#353638" }
};
var SCALARS = {
  "radius-xs": "4px",
  "radius-sm": "8px",
  "radius-md": "12px",
  "radius-lg": "16px",
  "radius-xl": "20px",
  "radius-panel": "28px",
  "ease-in-out": "cubic-bezier(.4, 0, .2, 1)",
  "duration": ".2s",
  "duration-fast": ".1s",
  "font-text": '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Helvetica Neue", Helvetica, Arial, sans-serif',
  "font-code": '"SF Mono", "JetBrains Mono", "Fira Code", Consolas, "Liberation Mono", Menlo, Courier, "PingFang SC", "Microsoft YaHei"'
};
var THEME_VERSION = "0.2.2-rc.5";
var SYNTAX = {
  string: { light: "#2f4c8f", dark: "#7aaaff" },
  number: { light: "#7c3aed", dark: "#a78bfa" },
  keyword: { light: "#2563eb", dark: "#7aaaff" },
  comment: { light: "#61666b", dark: "#979da6" },
  fn: { light: "#0f1115", dark: "#f9fafb" },
  punct: { light: "#61666b", dark: "#adb2b8" },
  meta: { light: "#0e3074", dark: "#93c5fd" },
  tag: { light: "#2563eb", dark: "#7aaaff" },
  attr: { light: "#7c3aed", dark: "#a78bfa" },
  add: { light: "#233c2c", dark: "#4ed17e" },
  del: { light: "#570c0c", dark: "#f25a5a" },
  hunk: { light: "#2563eb", dark: "#7aaaff" }
};

// src/host/theme.ts
function varsFor(mode) {
  const lines = [];
  for (const key of Object.keys(TOKENS)) {
    const literal = TOKENS[key]?.[mode];
    if (!literal) continue;
    lines.push(`  --dsh-${key.replace(/_/g, "-")}: ${literal};`);
  }
  for (const key of Object.keys(SYNTAX)) {
    const literal = SYNTAX[key]?.[mode];
    if (!literal) continue;
    lines.push(`  --dsh-code-${key}: ${literal};`);
  }
  if (mode === "light") {
    for (const key of Object.keys(SCALARS)) {
      const value = SCALARS[key];
      if (value === void 0) continue;
      lines.push(`  --dsh-${key}: ${value};`);
    }
  }
  return lines.join("\n");
}
function tokenCss() {
  return [
    ":root {",
    varsFor("light"),
    "  color-scheme: light dark;",
    "}",
    "@media (prefers-color-scheme: dark) {",
    "  :root {",
    varsFor("dark"),
    "  }",
    "}",
    "",
    "/* \u663E\u5F0F\u4E3B\u9898\u8986\u76D6\uFF1A\u5141\u8BB8\u8BFB\u8005\u624B\u52A8\u5207\u5230\u4EFB\u610F\u4E00\u5957\uFF08\u65E0\u9700\u811A\u672C\uFF0C\u9760 data-theme\uFF09 */",
    ':root[data-theme="light"] {',
    varsFor("light"),
    "}",
    ':root[data-theme="dark"] {',
    varsFor("dark"),
    "}"
  ].join("\n");
}
function componentCss() {
  return `
*, *::before, *::after { box-sizing: border-box; }

html { -webkit-text-size-adjust: 100%; }

body {
  margin: 0;
  background: var(--dsh-input-major);
  color: var(--dsh-label-primary);
  font-family: var(--dsh-font-text);
  font-size: 14px;
  line-height: 24px;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}

a { color: var(--dsh-link); text-decoration: none; font-weight: 500; }
a:hover { text-decoration: underline dotted var(--dsh-link); text-underline-offset: 3px; }
a.ext::after {
  content: "\u2197";
  display: inline-block;
  margin-left: 2px;
  font-size: .85em;
  opacity: .7;
  text-decoration: none;
}

/* ---------- \u6587\u6863\u5916\u58F3 ---------- */

.doc {
  max-width: 748px;
  margin: 0 auto;
  padding: 40px 24px 96px;
}

.doc-header {
  border-bottom: .5px solid var(--dsh-border-l2);
  padding-bottom: 20px;
  margin-bottom: 32px;
}

.doc-title {
  margin: 0;
  font-size: 24px;
  line-height: 32px;
  font-weight: 600;
  color: var(--dsh-brand-text);
  overflow-wrap: anywhere;
}

.doc-meta {
  margin-top: 10px;
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
  color: var(--dsh-label-tertiary);
  font-size: 12px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
}

.doc-meta .chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.doc-meta .chip + .chip::before {
  content: "";
  width: 2px;
  height: 2px;
  border-radius: 1px;
  background: var(--dsh-label-caption);
  margin-right: 9px;
}

.doc-meta .chip:first-child::before { content: none; }

.badge {
  display: inline-flex;
  align-items: center;
  border-radius: var(--dsh-radius-sm);
  padding: 1px 6px;
  font-size: 11px;
  line-height: 18px;
  background: var(--dsh-markdown-tag);
  color: var(--dsh-label-secondary);
}

.badge.warn {
  background: color-mix(in srgb, var(--dsh-state-warn-primary) 14%, transparent);
  color: var(--dsh-state-warn-primary);
}

/* ---------- \u6D88\u606F ---------- */

main { display: flex; flex-direction: column; gap: 28px; }

.msg { display: flex; flex-direction: column; }

.msg[data-role="user"] {
  align-items: flex-end;
  gap: 8px;
}

.msg[data-role="assistant"] {
  align-items: stretch;
  gap: 4px;
}

.bubble {
  max-width: min(calc(748px * .702), 82%);
  background: var(--dsh-bubble);
  border-radius: var(--dsh-radius-xl);
  padding: 10px 16px;
  font-size: 14px;
  line-height: 22px;
  color: var(--dsh-label-primary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
}

/* \u6D88\u606F\u5934\u90E8\uFF1A\u6A21\u578B\u540D\u653E\u5DE6\u4FA7\uFF0C\u4E0E DSH \u539F\u4F1A\u8BDD\u4E00\u81F4\u3002
   \u6CA1\u6709\u6A21\u578B\u4FE1\u606F\u65F6\u6574\u4E2A header \u4E0D\u6E32\u67D3\uFF0C\u4E0D\u7559\u7A7A\u884C\u3002 */
.msg-head {
  display: flex;
  align-items: center;
  min-height: 24px;
  margin-bottom: 2px;
}

.msg-model {
  color: var(--dsh-label-tertiary);
  font-size: 12px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
}

/* ---------- \u6587\u4EF6\u5143\u4FE1\u606F ---------- */

/*
 * \u7528\u6237\u6D88\u606F\u91CC\u7684\u56FE\u7247\u5BB9\u5668\uFF08html.ts \u91CC\u7684 div.user-media\uFF09\uFF1A
 * \u4E0E\u6C14\u6CE1\u540C\u4FA7\u5BF9\u9F50\uFF0C\u91CC\u9762\u518D\u653E .images\u3002\u6CA1\u6709\u5B83\u65F6\u7F29\u7565\u56FE\u4F1A\u6A2A\u8DE8\u6574\u884C\uFF0C
 * \u628A\u53F3\u4FA7\u5BF9\u9F50\u7684\u7528\u6237\u6D88\u606F\u6491\u6210\u5DE6\u5BF9\u9F50\u7684\u5757\u3002
 */
.user-media {
  display: flex;
  justify-content: flex-end;
  max-width: 100%;
}

.user-media .images {
  justify-content: flex-end;
  margin: 0;
}

.files {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: flex-end;
  max-width: 100%;
}

.file-card {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  width: 240px;
  max-width: 100%;
  min-height: 64px;
  padding: 8px 12px;
  border: .5px solid var(--dsh-border-l2);
  border-radius: var(--dsh-radius-lg);
  background: var(--dsh-input-major);
}

.file-type {
  flex: none;
  width: 28px;
  height: 28px;
  display: grid;
  place-items: center;
  border-radius: var(--dsh-radius-sm);
  background: var(--dsh-markdown-tag);
  color: var(--dsh-label-secondary);
  font-family: var(--dsh-font-code);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: -.02em;
}

.file-body { min-width: 0; display: flex; flex-direction: column; }

.file-name {
  color: var(--dsh-label-primary);
  font-size: 14px;
  font-weight: 500;
  line-height: 22px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.file-meta { color: var(--dsh-label-tertiary); font-size: 12px; line-height: 15px; }

/* ---------- \u672C\u8F6E\u6587\u4EF6\u6539\u52A8\u6458\u8981\uFF08\u5BF9\u5E94 DSH \u7684\u300C\u5DF2\u7F16\u8F91 N \u4E2A\u6587\u4EF6\u300D\uFF09 ---------- */

details.changes {
  margin: 8px 0 2px;
  border: .5px solid var(--dsh-border-l2);
  border-radius: var(--dsh-radius-lg);
  background: var(--dsh-input-major);
  overflow: hidden;
}

details.changes > summary {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  padding: 8px 14px;
  cursor: pointer;
  list-style: none;
  color: var(--dsh-label-primary);
  font-size: 13px;
  line-height: 20px;
}

details.changes > summary::-webkit-details-marker { display: none; }

/* \u7528\u65CB\u8F6C\u7684\u4E09\u89D2\u66FF\u4EE3\u9ED8\u8BA4\u7BAD\u5934\uFF0C\u4FDD\u6301\u96F6\u811A\u672C\u3001\u7EAF CSS */
details.changes > summary::before {
  content: "";
  flex: none;
  width: 0;
  height: 0;
  border-left: 5px solid var(--dsh-label-tertiary);
  border-top: 4px solid transparent;
  border-bottom: 4px solid transparent;
  transition: transform .15s ease;
}

details.changes[open] > summary::before { transform: rotate(90deg); }

.chg-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.chg-added { color: var(--dsh-state-success-primary); font-variant-numeric: tabular-nums; }
.chg-deleted { color: var(--dsh-state-error-primary); font-variant-numeric: tabular-nums; }

details.changes > summary .chg-added,
details.changes > summary .chg-deleted { flex: none; font-size: 12px; }

.chg-body { border-top: .5px solid var(--dsh-border-l2); padding: 6px 0; }

.chg-list { margin: 0; padding: 0; list-style: none; }

.chg-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 3px 14px;
  font-size: 12px;
  line-height: 20px;
}

.chg-path {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsh-label-secondary);
  font-family: var(--dsh-font-code);
}

.chg-stat { flex: none; display: inline-flex; gap: 8px; font-variant-numeric: tabular-nums; }

.chg-note { color: var(--dsh-label-tertiary); }

.chg-more { color: var(--dsh-label-tertiary); font-style: italic; }

/* \u53EF\u70B9\u7684\u6587\u4EF6\u884C\uFF1A\u6574\u884C\u662F\u4E00\u6761\u6307\u5411\u62BD\u5C49\u7684\u94FE\u63A5 */
.chg-row .chg-link,
.chg-link {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1 1 auto;
  min-width: 0;
  padding: 3px 0;
  color: inherit;
  text-decoration: none;
  border-radius: var(--dsh-radius-sm);
  transition: background 100ms ease;
}

.chg-link:hover { background: var(--dsh-markdown-tag); }

.chg-link .chg-path {
  text-decoration: underline;
  text-decoration-color: transparent;
  text-underline-offset: 2px;
  transition: text-decoration-color 100ms ease;
}

.chg-link:hover .chg-path { text-decoration-color: currentColor; }

/* \u6CA1\u6709 diff \u7684\u884C\u4E0D\u53EF\u70B9 */
.chg-row[data-no-diff] .chg-path { text-decoration: none; }

.chg-note-line {
  margin: 8px 14px 0;
  color: var(--dsh-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}

/* ---------- diff \u53F3\u4FA7\u62BD\u5C49\uFF08\u7EAF CSS :target\uFF0C\u96F6 JS\uFF09 ---------- */

/*
 * \u70B9\u51FB\u6587\u4EF6\u884C \u2192 \u6D4F\u89C8\u5668\u8DF3\u5230 #diff-N-M \u2192 \u8BE5\u62BD\u5C49\u5339\u914D :target \u2192 \u6ED1\u5165\u3002
 * \u5173\u95ED\u6309\u94AE\u6307\u5411\u4E0D\u5B58\u5728\u7684\u951A\u70B9 #diff-closed\uFF0C\u70B9\u51FB\u540E :target \u5931\u914D \u2192 \u6ED1\u51FA\u3002
 * \u62BD\u5C49\u56FA\u5B9A\u5728\u53F3\u4FA7\u3001\u59CB\u7EC8\u5360\u636E\u6587\u6863\u4F46\u9ED8\u8BA4\u79FB\u51FA\u5C4F\u5E55\uFF0C\u6240\u4EE5\u4E0D\u5F71\u54CD\u6B63\u6587\u6392\u7248\u3002
 */
.dif-drawer {
  position: fixed;
  top: 0;
  right: 0;
  z-index: 40;
  display: flex;
  flex-direction: column;
  width: min(560px, 92vw);
  height: 100vh;
  border-left: .5px solid var(--dsh-border-l2);
  background: var(--dsh-bg-base);
  box-shadow: -8px 0 24px rgba(0, 0, 0, .08);
  transform: translateX(102%);
  visibility: hidden;
  transition: transform .18s ease, visibility .18s ease;
}

.dif-drawer:target {
  transform: translateX(0);
  visibility: visible;
}

.dif-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
  padding: 12px 16px;
  border-bottom: .5px solid var(--dsh-border-l2);
}

.dif-path {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsh-label-primary);
  font-family: var(--dsh-font-code);
  font-size: 13px;
}

.dif-stat { flex: none; display: inline-flex; gap: 8px; font-size: 12px; font-variant-numeric: tabular-nums; }

.dif-close {
  flex: none;
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: var(--dsh-radius-sm);
  color: var(--dsh-label-tertiary);
  font-size: 18px;
  line-height: 1;
  text-decoration: none;
}

.dif-close:hover { background: var(--dsh-markdown-tag); color: var(--dsh-label-primary); }

.dif-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 8px 0 24px;
}

.dif-empty {
  margin: 12px 16px;
  color: var(--dsh-label-tertiary);
  font-size: 13px;
  line-height: 20px;
}

.dif-hunk {
  border-collapse: collapse;
  width: 100%;
  font-family: var(--dsh-font-code);
  font-size: 12px;
  line-height: 18px;
}

.dif-no {
  width: 1%;
  padding: 0 8px;
  color: var(--dsh-label-caption);
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  vertical-align: top;
  user-select: none;
}

.dif-text {
  padding: 0 16px 0 8px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--dsh-label-primary);
  vertical-align: top;
}

.dif-mark { display: inline-block; width: 1ch; color: inherit; opacity: .5; }

/* \u589E\u5220\u884C\u7684\u5E95\u8272\uFF0C\u6DF1\u6D45\u4E3B\u9898\u90FD\u53EF\u7528 color-mix */
.dif-line[data-kind="add"] { background: color-mix(in srgb, var(--dsh-state-success-primary) 12%, transparent); }
.dif-line[data-kind="del"] { background: color-mix(in srgb, var(--dsh-state-error-primary) 12%, transparent); }
.dif-line[data-kind="ctx"] { color: var(--dsh-label-secondary); }

@media (prefers-reduced-motion: reduce) {
  .dif-drawer { transition: none; }
}

/* \u6253\u5370\u65F6\u62BD\u5C49\u4E0D\u5360\u4F4D */
@media print {
  .dif-drawer { display: none; }
}


/* ---------- \u8FD0\u884C\u4E2D\u8F6E\u6B21\u7684\u6A2A\u5E45 ---------- */

/*
 * \u5BFC\u51FA\u4EA7\u7269\u4EE5\u300C\u5DF2\u5B8C\u6210\u300D\u6001\u4E3A\u57FA\u51C6\uFF1B\u4F1A\u8BDD\u4ECD\u5728\u8DD1\u65F6\u8FD9\u4E00\u8F6E\u6CA1\u6709 turn/end\uFF0C
 * \u4E0D\u80FD\u7ED9\u300C\u5DF2\u5B8C\u6210\uFF0C\u7528\u65F6 X\u300D\uFF0C\u6539\u4E3A\u660E\u786E\u6807\u6CE8\u8FD9\u662F\u5FEB\u7167\u3002
 */
.turn-open {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 2px 0 6px;
  padding: 6px 12px;
  border: .5px solid var(--dsh-border-l2);
  border-radius: var(--dsh-radius-sm);
  background: var(--dsh-markdown-tag);
  color: var(--dsh-label-tertiary);
  font-size: 13px;
  line-height: 20px;
}

.open-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--dsh-state-warn-primary);
}

.open-text { color: var(--dsh-label-secondary); }

.open-elapsed { font-variant-numeric: tabular-nums; }

.open-note { margin-left: auto; font-size: 12px; }

/* ---------- \u63D0\u95EE\uFF08ask_user_question\uFF09 ---------- */

/*
 * \u7ED3\u6784\u5BF9\u9F50 DSH \u7684 QuestionToolRow\uFF1A
 *   \u884C\uFF1A\u56FE\u6807 16px + \u300C\u63D0\u95EE\u300D13/24 + 2\xD72 \u5706\u70B9 + \u6458\u8981 13/24 \u622A\u65AD + \u7BAD\u5934
 *   \u4F53\uFF1AAskQuestionCard\uFF0Cdt \u95EE\u9898 tertiary \u7070 / dd \u56DE\u7B54 primary
 * \u884C\u4E0E\u5176\u5B83\u5DE5\u5177\u884C\u540C\u4E00\u5957\u89C6\u89C9\uFF08\u5C0F\u578B\u7070\u8272\u53EF\u70B9\u51FB\u6587\u5B57\uFF09\uFF0C\u9ED8\u8BA4\u6536\u8D77\u3002
 */

.ask-row { display: flex; flex-direction: column; }

.ask-disclosure { margin: 2px 0; }

.ask-disclosure > summary {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  padding: 2px 0;
  list-style: none;
  cursor: pointer;
  color: var(--dsh-label-tertiary);
  font-size: 13px;
  line-height: 24px;
  transition: color 100ms ease;
}

.ask-disclosure > summary::-webkit-details-marker { display: none; }
.ask-disclosure > summary:hover { color: var(--dsh-label-secondary); }

/* \u95EE\u53F7\u56FE\u6807\uFF1ADSH \u7528 IconQuestionOutlineRegular\uFF0C\u9759\u6001\u4EA7\u7269\u7528\u7EAF CSS \u753B */
.ask-icon {
  position: relative;
  flex: none;
  width: 16px;
  height: 16px;
  border: 1px solid currentColor;
  border-radius: 50%;
  opacity: .75;
}

.ask-icon::after {
  content: "?";
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  font-size: 10px;
  line-height: 1;
}

.ask-title { flex: none; font-weight: 400; }

/* 2\xD72 \u5706\u70B9\u5206\u9694\u7B26\uFF1ADSH \u7684 .sep */
.ask-sep {
  flex: none;
  width: 2px;
  height: 2px;
  margin: 0 8px 0 -2px;
  border-radius: 1px;
  background: var(--dsh-label-caption);
}

.ask-summary {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  line-height: 24px;
}

.ask-chevron {
  flex: none;
  width: 0;
  height: 0;
  margin-left: 4px;
  border-top: 4px solid transparent;
  border-bottom: 4px solid transparent;
  border-left: 5px solid currentColor;
  opacity: .7;
  transition: transform 100ms ease;
}

.ask-disclosure[open] > summary .ask-chevron { transform: rotate(90deg); }

/* ---- AskQuestionCard ---- */

.ask-body { padding: 4px 0 2px; }

.ask-card {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-height: 360px;
  margin: 4px 0 4px 4px;
  padding: 16px 20px;
  overflow-y: auto;
  border: .5px solid var(--dsh-border-l1);
  border-radius: var(--dsh-radius-lg);
  background: var(--dsh-input-major);
}

.ask-list { margin: 0; padding: 0; display: flex; flex-direction: column; gap: 16px; }

.ask-item { display: flex; flex-direction: column; gap: 2px; min-width: 0; }

.ask-dt,
.ask-dd { margin: 0; }

.ask-header {
  display: block;
  color: var(--dsh-label-tertiary);
  font-size: 14px;
  line-height: 24px;
}

/* \u95EE\u9898\uFF1Atertiary \u7070\uFF0C\u4E0E\u56DE\u7B54\u5F62\u6210\u5C42\u7EA7\u5DEE */
.ask-question {
  display: block;
  margin: 0;
  color: var(--dsh-label-tertiary);
  font-size: 14px;
  line-height: 24px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

/* \u56DE\u7B54\uFF1Aprimary \u767D\uFF0C\u4E00\u6574\u884C */
.ask-dd {
  color: var(--dsh-label-primary);
  font-size: 14px;
  line-height: 24px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.ask-answer-line { display: block; }

.ask-skipped { color: var(--dsh-label-tertiary); }

/* \u672A\u56DE\u7B54\u6001\uFF1A\u4E00\u53E5\u7ED3\u8BBA + \u95EE\u9898\u5217\u8868 */
.ask-verdict {
  margin: 0;
  color: var(--dsh-label-primary);
  font-size: 14px;
  line-height: 24px;
}

.ask-question-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding-left: 20px;
  color: var(--dsh-label-tertiary);
  font-size: 14px;
  line-height: 24px;
}

.ask-list-item { white-space: pre-wrap; overflow-wrap: anywhere; }

/* ---------- \u4E00\u8F6E\u7684\u8FC7\u7A0B\u6298\u53E0\uFF08\u300C\u5DF2\u5B8C\u6210\uFF0C\u7528\u65F6 2\u520626\u79D2\u300D\uFF09 ---------- */

/*
 * \u7ED3\u6784\uFF08\u5BF9\u9F50 DSH \u7684\u5E73\u7EA7\u6A21\u578B\uFF09\uFF1A
 *
 *   details.turn-process     \u6298\u53E0\u5934\uFF0C\u72EC\u7ACB\u5757
 *   div.turn-flow            \u5185\u5BB9\u533A\uFF0C\u662F\u6298\u53E0\u5934\u7684\u76F8\u90BB\u5144\u5F1F
 *     div.turn-run           \u8FC7\u7A0B\u7EC4 \u2014\u2014 \u53D7\u6298\u53E0\u5934\u63A7\u5236
 *     div.turn-reply         \u4E2D\u95F4\u56DE\u590D \u2014\u2014 \u6C38\u8FDC\u53EF\u89C1
 *     div.turn-run           \u8FC7\u7A0B\u7EC4
 *     div.turn-answer        \u6700\u7EC8\u7B54\u6848 \u2014\u2014 \u6C38\u8FDC\u53EF\u89C1
 *
 * \u4E0D\u8981\u7ED9 details \u8BBE display\uFF08\u4F1A\u7834\u574F\u6536\u8D77\u65F6\u7684\u5185\u5BB9\u9690\u85CF\uFF09\uFF1B
 * \u4E5F\u4E0D\u8981\u8BA9\u5B83\u5305\u88F9\u5185\u5BB9\u533A\uFF08\u90A3\u4F1A\u628A\u56DE\u590D\u4E00\u8D77\u85CF\u6389\uFF09\u3002
 */
details.turn-process {
  margin: 2px 0 0;
}

details.turn-process > summary {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 33px;
  padding: 0 0 8px;
  list-style: none;
  cursor: pointer;
  color: var(--dsh-label-tertiary);
  font-size: 14px;
  line-height: 24px;
  border-bottom: .5px solid var(--dsh-border-l2);
  transition: color 100ms ease;
}

details.turn-process > summary::-webkit-details-marker { display: none; }
details.turn-process > summary:hover { color: var(--dsh-label-secondary); }

.tp-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.tp-num {
  font-family: var(--dsh-font-code);
  font-variant-numeric: tabular-nums;
}

.tp-chevron {
  flex: none;
  width: 0;
  height: 0;
  margin-left: 4px;
  border-top: 4px solid transparent;
  border-bottom: 4px solid transparent;
  border-left: 5px solid currentColor;
  transition: transform 100ms ease;
}

details.turn-process[open] > summary .tp-chevron { transform: rotate(90deg); }

.turn-flow {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 8px;
}

.turn-run {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

/*
 * \u6536\u8D77\u65F6\u53EA\u9690\u85CF\u8FC7\u7A0B\u7EC4\u3002\u9009\u62E9\u5668\u8981\u6C42 details \u4E0E .turn-flow \u662F\u76F8\u90BB\u5144\u5F1F\uFF0C
 * \u4E0E HTML \u7ED3\u6784\u4E00\u4E00\u5BF9\u5E94\uFF1B.turn-reply / .turn-answer \u4E0D\u5728\u5339\u914D\u8303\u56F4\uFF0C
 * \u6240\u4EE5\u56DE\u590D\u4E0E\u6700\u7EC8\u7B54\u6848\u6C38\u8FDC\u53EF\u89C1 \u2014\u2014 \u8FD9\u6B63\u662F DSH \u7684 foldedReplies: 'all'\u3002
 */
details.turn-process:not([open]) + .turn-flow > .turn-run { display: none; }

.turn-reply,
.turn-answer,
.turn-ask {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

/* ---------- \u56FE\u7247\u7F29\u7565\u56FE\u4E0E\u653E\u5927\u5C42 ---------- */

/* \u7F29\u7565\u56FE\uFF1A320px \u5BBD\u4E0A\u9650\uFF0C\u4FDD\u6301\u6BD4\u4F8B\uFF0C\u591A\u56FE\u6A2A\u6392\u6362\u884C */
.images {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 8px 0 2px;
}

.img-thumb {
  display: block;
  max-width: 320px;
  border: .5px solid var(--dsh-border-l2);
  border-radius: var(--dsh-radius-md);
  overflow: hidden;
  line-height: 0;
  transition: border-color 120ms ease;
}

.img-thumb:hover { border-color: var(--dsh-label-tertiary); }

.img-thumb img {
  display: block;
  width: auto;
  max-width: 100%;
  height: auto;
  max-height: 320px;
  object-fit: contain;
}

/*
 * \u653E\u5927\u5C42\uFF1A\u9ED8\u8BA4\u4E0D\u663E\u793A\uFF0C:target \u547D\u4E2D\u624D\u94FA\u6EE1\u89C6\u53E3\u3002
 * \u7528 fixed + \u534A\u900F\u660E\u5E95\uFF0C\u628A\u5168\u56FE\u5C45\u4E2D\uFF1B\u5173\u95ED\u6309\u94AE\u6307\u5411\u4E0D\u5B58\u5728\u7684\u951A\u70B9\u8BA9 :target \u5931\u914D\u3002
 *
 * \u5C42\u7EA7\uFF1A\u6B63\u6587\u91CC\u7684 details / \u56FE\u7247\u6CA1\u6709\u5168\u5C40 z-index\uFF0C\u4F46\u90FD\u53EF\u80FD\u5E26\u5B9A\u4F4D\u4E0E\u80CC\u666F\u8272\u3002
 * \u653E\u5927\u5C42\u5FC5\u987B\u538B\u5728\u6240\u6709\u6B63\u6587\u5185\u5BB9\u4E4B\u4E0A\uFF0890 > diff \u62BD\u5C49\u7684 40\uFF09\uFF0C
 * \u5426\u5219\u4ECE diff \u62BD\u5C49\u91CC\u70B9\u5F00\u7684\u56FE\u7247\u4F1A\u88AB\u62BD\u5C49\u76D6\u4F4F\u4E00\u534A\u3002
 */
.img-lightbox {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: none;
  align-items: center;
  justify-content: center;
  padding: 48px 32px;
  background: rgba(0, 0, 0, .82);
}

.img-lightbox:target { display: flex; }

.img-lightbox img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  border-radius: var(--dsh-radius-sm);
  box-shadow: 0 8px 40px rgba(0, 0, 0, .5);
}

.lb-close {
  position: absolute;
  top: 16px;
  right: 20px;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  background: rgba(255, 255, 255, .12);
  color: #fff;
  font-size: 24px;
  line-height: 1;
  text-decoration: none;
}

.lb-close:hover { background: rgba(255, 255, 255, .24); }

.lb-caption {
  position: absolute;
  bottom: 16px;
  left: 50%;
  transform: translateX(-50%);
  max-width: 80vw;
  overflow: hidden;
  color: rgba(255, 255, 255, .75);
  font-size: 12px;
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media print {
  .img-lightbox { display: none !important; }
}

/* ---------- \u4EA4\u4ED8\u6587\u4EF6\u5361\u7247\uFF08deliverables/presented\uFF09 ---------- */

.deliverables {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 8px 0 2px;
}

/* \u5BF9\u9F50 DSH \u7684 PresentedFileCard\uFF1A60px \u9AD8\u3001\u56FE\u6807 40px\u3001\u5706\u89D2 16px */
.dl-card {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  height: 60px;
  padding: 8px 10px;
  border: .5px solid var(--dsh-border-l1);
  border-radius: var(--dsh-radius-lg);
  background: var(--dsh-bg-base);
}

.dl-icon {
  flex: none;
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border: .5px solid var(--dsh-border-l1);
  border-radius: 10px;
  background: var(--dsh-markdown-tag);
  color: var(--dsh-label-secondary);
  font-family: var(--dsh-font-code);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: -.02em;
}

.dl-body { display: flex; flex: 1; flex-direction: column; gap: 2px; min-width: 0; }

.dl-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsh-label-primary);
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
}

.dl-desc {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsh-label-tertiary);
  font-size: 10px;
  line-height: 16px;
}

/* \u56FE\u7247\u7C7B\u4EA4\u4ED8\uFF1A\u6574\u5F20\u5361\u7247\u53EF\u70B9\uFF0C\u5DE6\u4FA7\u6362\u6210\u7F29\u7565\u56FE */
.dl-card-image {
  color: inherit;
  text-decoration: none;
  cursor: pointer;
  transition: border-color 120ms ease;
}

.dl-card-image:hover { border-color: var(--dsh-label-tertiary); }

.dl-thumb {
  flex: none;
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  overflow: hidden;
  border: .5px solid var(--dsh-border-l1);
  border-radius: 10px;
  background: var(--dsh-markdown-tag);
}

.dl-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

/* \u56FE\u7247\u8BFB\u4E0D\u5230\u65F6\u7684\u8BF4\u660E\uFF08\u6587\u4EF6\u5DF2\u5220\u9664/\u8FC7\u5927\uFF09 */
.dl-missing {
  color: var(--dsh-state-warn-primary);
  font-size: 10px;
  line-height: 16px;
}

/* ---------- \u6298\u53E0\u5757\uFF08\u601D\u8003 / \u5DE5\u5177 / \u68C0\u7D22 / \u6DF1\u7814\uFF09 ---------- */

details.process {
  margin: 2px 0;
  border-radius: var(--dsh-radius-sm);
}

details.process > summary {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 28px;
  padding: 2px 0;
  cursor: pointer;
  color: var(--dsh-label-tertiary);
  font-size: 13px;
  line-height: 20px;
  list-style: none;
  user-select: none;
}

details.process > summary::-webkit-details-marker { display: none; }

details.process > summary::after {
  content: "";
  flex: none;
  width: 6px;
  height: 6px;
  margin-right: 2px;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: rotate(-45deg);
  transition: transform var(--dsh-duration-fast) var(--dsh-ease-in-out);
}

details.process[open] > summary::after { transform: rotate(45deg); }

@media (hover: hover) {
  details.process > summary:hover { color: var(--dsh-label-secondary); }
}

details.process > summary:focus-visible {
  outline: 1.5px solid var(--dsh-link);
  outline-offset: 2px;
  border-radius: var(--dsh-radius-xs);
}

.sum-name {
  flex: none;
  color: var(--dsh-label-secondary);
  font-family: var(--dsh-font-code);
  font-size: 12px;
}

.sum-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sum-dot {
  flex: none;
  width: 2px;
  height: 2px;
  border-radius: 1px;
  background: var(--dsh-label-caption);
}

.sum-state {
  flex: none;
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.sum-state::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dsh-state-success-primary);
}

.sum-state[data-status="error"] { color: var(--dsh-state-error-primary); }
.sum-state[data-status="error"]::before { background: var(--dsh-state-error-primary); }
.sum-state[data-status="pending"] { color: var(--dsh-label-tertiary); }
.sum-state[data-status="pending"]::before { background: var(--dsh-state-warn-primary); }

.process-body {
  margin: 4px 0 8px 22px;
  color: var(--dsh-label-tertiary);
  font-size: 13px;
  line-height: 22px;
  overflow-wrap: anywhere;
}

.process-body > *:first-child { margin-top: 0; }
.process-body > *:last-child { margin-bottom: 0; }

.kv {
  display: grid;
  grid-template-columns: minmax(72px, auto) minmax(0, 1fr);
  gap: 2px 14px;
  margin: 0 0 8px;
}

.kv dt {
  color: var(--dsh-label-caption);
  font-family: var(--dsh-font-code);
  font-size: 11px;
  line-height: 20px;
}

.kv dd {
  margin: 0;
  color: var(--dsh-label-secondary);
  font-family: var(--dsh-font-code);
  font-size: 11px;
  line-height: 20px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

pre.out {
  margin: 8px 0 0;
  padding: 8px 12px;
  max-height: 260px;
  overflow: auto;
  border-radius: var(--dsh-radius-sm);
  background: var(--dsh-markdown-code-block);
  border: .5px solid var(--dsh-border-l1);
  font-family: var(--dsh-font-code);
  font-size: 11px;
  line-height: 19px;
  color: var(--dsh-label-secondary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.trunc-note {
  margin-top: 6px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--dsh-label-tertiary);
}

/* ---------- \u68C0\u7D22\u7ED3\u679C ---------- */

.results { margin: 6px 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 8px; }

.result {
  padding: 8px 12px;
  border: .5px solid var(--dsh-border-l1);
  border-radius: var(--dsh-radius-sm);
  background: var(--dsh-markdown-citation);
}

.result-title { font-size: 13px; line-height: 20px; color: var(--dsh-label-primary); font-weight: 500; }
.result-title a { font-weight: 500; }
.result-site { font-size: 11px; line-height: 16px; color: var(--dsh-label-tertiary); margin-top: 2px; }
.result-snippet { font-size: 12px; line-height: 20px; color: var(--dsh-label-secondary); margin-top: 4px; }

/* ---------- Markdown \u6B63\u6587 ---------- */

.md {
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 14px;
  line-height: 24px;
  color: var(--dsh-label-primary);
}

.md > *:first-child { margin-top: 0 !important; }
.md > *:last-child { margin-bottom: 0 !important; }

.md h1 { font-size: 21px; line-height: 30px; font-weight: 700; margin: 32px 0 16px; }
.md h2 { font-size: 19px; line-height: 28px; font-weight: 700; margin: 32px 0 16px; }
.md h3 { font-size: 18px; line-height: 26px; font-weight: 700; margin: 32px 0 16px; }
.md h4 { font-size: 14px; line-height: 24px; font-weight: 600; margin: 16px 0; }
.md h5, .md h6 { font-size: 14px; line-height: 24px; font-weight: 600; margin: 16px 0; color: var(--dsh-label-secondary); }
.md h1 strong, .md h2 strong, .md h3 strong, .md h4 strong { font-weight: inherit; }
.md h1 code, .md h2 code, .md h3 code, .md h4 code { font: inherit; font-family: var(--dsh-font-code); }

.md p { margin: 16px 0; }
.md strong { font-weight: 600; }

.md ul, .md ol { margin: 16px 0; padding-left: 18px; }
.md li:not(:first-child) { margin-top: 6px; }
.md li > ul, .md li > ol { margin-top: 4px; }
.md li::marker { color: var(--dsh-label-secondary); line-height: 24px; }
.md li > p { margin: 8px 0; }
.md li > *:first-child { margin-top: 0; }
.md li > *:last-child { margin-bottom: 0; }

.md blockquote {
  margin: 16px 0;
  padding-left: 14px;
  border-left: 2px solid var(--dsh-label-caption);
  color: var(--dsh-label-secondary);
}

.md hr {
  display: block;
  border: none;
  height: .5px;
  margin: 32px 0;
  background: var(--dsh-border-l2);
}

.md :not(pre) > code {
  font-family: var(--dsh-font-code);
  font-size: .875em;
  padding: 1px 5px;
  border-radius: var(--dsh-radius-xs);
  background: var(--dsh-markdown-inline-code);
  border: .5px solid var(--dsh-border-l1);
  overflow-wrap: break-word;
}

.task-box {
  display: inline-block;
  width: 12px;
  height: 12px;
  margin-right: 7px;
  vertical-align: -1px;
  border: 1.5px solid var(--dsh-label-caption);
  border-radius: 3px;
}

.task-box.task-done {
  background: var(--dsh-label-secondary);
  border-color: var(--dsh-label-secondary);
}

/* \u4EE3\u7801\u5757\uFF1A\u4E0E DSH \u4E00\u81F4\u2014\u2014radius-lg\uFF0C\u9876\u90E8 banner \u6761\uFF0C11px/19px */
.code-block {
  margin: 16px 0;
  border-radius: var(--dsh-radius-lg);
  background: var(--dsh-markdown-code-block);
  color: var(--dsh-label-primary);
  overflow: hidden;
}

.code-banner {
  padding: 9px 14px;
  background: var(--dsh-markdown-code-block-banner);
  border-bottom: .5px solid var(--dsh-border-l1);
  font-size: 11px;
  line-height: 18px;
  color: var(--dsh-label-tertiary);
}

.code-lang { font-family: var(--dsh-font-text); letter-spacing: .02em; }

.code-block pre {
  margin: 0;
  padding: 16px;
  overflow-x: auto;
  font-family: var(--dsh-font-code);
  font-size: 11px;
  line-height: 19px;
  tab-size: 2;
}

.code-block pre code {
  font: inherit;
  background: none;
  padding: 0;
  border: 0;
  white-space: pre;
}

/* \u8868\u683C\uFF1A\u4E0E DSH \u4E00\u81F4\u2014\u2014\u65E0\u5916\u6846\uFF0C\u4EC5\u884C\u5E95\u7EC6\u7EBF */
.table-wrap { max-width: 100%; overflow-x: auto; margin: 16px 0; }
.table-wrap table { border-collapse: collapse; width: 100%; min-width: max-content; }
.table-wrap th {
  text-align: start;
  padding: 10px 16px;
  font-size: 13px;
  line-height: 22px;
  font-weight: 500;
  color: var(--dsh-label-primary);
  border-bottom: .5px solid var(--dsh-border-l3);
  min-width: 100px;
  max-width: min(30vw, 320px);
}
.table-wrap td {
  padding: 10px 16px;
  font-size: 13px;
  line-height: 22px;
  color: var(--dsh-label-secondary);
  border-bottom: .5px solid var(--dsh-border-l2);
  min-width: 100px;
  max-width: min(30vw, 320px);
}
.table-wrap th:first-child, .table-wrap td:first-child { padding-left: 0; }
.table-wrap td:last-child { padding-right: 0; }
.table-wrap table code { font-size: 11px; }

/* ---------- \u8BED\u6CD5\u9AD8\u4EAE ----------
 * \u53D6\u503C\u6765\u81EA tokens.generated.ts \u7684 SYNTAX \u8868\uFF1ADSH \u540C\u65CF\u8272\u9636\u91CC\u5C0F\u5B57\u5BF9\u6BD4\u5EA6\u8FBE\u6807\u7684\u503C\u3002
 * \u4E0D\u590D\u7528 state-* \u8BED\u4E49\u8272\u2014\u2014\u90A3\u7EC4\u5728\u6D45\u8272\u4E0B\u505A\u4EE3\u7801\u7740\u8272\u5BF9\u6BD4\u5EA6\u4E0D\u8DB3\uFF08\u89C1\u8BE5\u8868\u6CE8\u91CA\uFF09\u3002 */
.tok-comment { color: var(--dsh-code-comment); font-style: italic; }
.tok-string { color: var(--dsh-code-string); }
.tok-number { color: var(--dsh-code-number); }
.tok-keyword { color: var(--dsh-code-keyword); font-weight: 500; }
.tok-key { color: var(--dsh-code-string); }
.tok-fn { color: var(--dsh-code-fn); }
.tok-tag { color: var(--dsh-code-tag); }
.tok-attr { color: var(--dsh-code-attr); }
.tok-punct { color: var(--dsh-code-punct); }
.tok-meta { color: var(--dsh-code-meta); }
.tok-diff-add { color: var(--dsh-code-add); }
.tok-diff-del { color: var(--dsh-code-del); }
.tok-diff-hunk { color: var(--dsh-code-hunk); }
.tok-diff-meta { color: var(--dsh-code-punct); }

/* ---------- \u9875\u811A ---------- */

.doc-footer {
  margin-top: 56px;
  padding-top: 20px;
  border-top: .5px solid var(--dsh-border-l2);
  color: var(--dsh-label-tertiary);
  font-size: 12px;
  line-height: 20px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.doc-footer p { margin: 0; }
.doc-footer ul { margin: 0; padding-left: 18px; }
.doc-footer code { font-family: var(--dsh-font-code); font-size: 11px; }

/* ---------- \u6253\u5370 ---------- */
@media print {
  .doc { max-width: none; padding: 0; }
  details.process { break-inside: avoid; }
  details.process > summary { cursor: default; }
  .code-block pre { overflow: visible; white-space: pre-wrap; }
}

/* ---------- \u7A84\u5C4F ---------- */
@media (max-width: 640px) {
  .doc { padding: 24px 16px 64px; }
  .bubble { max-width: 92%; }
  .md h1 { font-size: 19px; line-height: 28px; margin: 24px 0 12px; }
  .md h2 { font-size: 18px; line-height: 26px; margin: 24px 0 12px; }
  .md h3 { font-size: 16px; line-height: 24px; margin: 24px 0 12px; }
  .table-wrap th, .table-wrap td { max-width: 60vw; }
}
`.trim();
}
function themeCss() {
  return `/* DSH \u8BBE\u8BA1\u4EE4\u724C\u5FEB\u7167 ${THEME_VERSION} \u2014\u2014 \u5B57\u9762\u503C\u5185\u8054\uFF0C\u5BFC\u51FA\u540E\u72EC\u7ACB\u53EF\u7528 */
${tokenCss()}

${componentCss()}
`;
}

// src/host/html.ts
var GENERATOR = "dsh-share-html";
function renderHtml(model, meta = {}) {
  resetDomIds();
  const started = performanceNow();
  const warnings = [...meta.warnings ?? []];
  const version = meta.version ?? "0.1.0";
  const lang = meta.lang ?? "zh-CN";
  const stats = { turns: model.turns.length, messages: 0, toolCalls: 0, elapsedMs: 0 };
  const body = [];
  for (const turn of model.turns) {
    if (turn.user) {
      stats.messages += 1;
      body.push(renderUserMessage(turn.user));
    }
    const turnModels = [];
    for (const msg of turn.assistants) {
      stats.messages += 1;
      stats.toolCalls += msg.blocks.filter((b) => b.kind === "tool").length;
      if (msg.model && !turnModels.includes(msg.model)) turnModels.push(msg.model);
    }
    if (!turn.assistants.length) continue;
    const answerStep = turn.answerStep ?? null;
    const rows = [];
    const tailRows = [];
    let run = null;
    const ensureRun = () => run ??= { parts: [], tools: [] };
    const flushRun = () => {
      if (run === null) return;
      const { parts, tools } = run;
      run = null;
      if (!parts.length && !tools.length) return;
      rows.push({ kind: "process", html: parts.join("\n"), tools });
    };
    for (const msg of turn.assistants) {
      const isAnswer = answerStep !== null && msg.step !== void 0 && msg.step >= answerStep;
      const replies = msg.blocks.filter((b) => b.kind === "text" && b.md.trim() !== "");
      const thinks = msg.blocks.filter((b) => b.kind === "reasoning" && b.text.trim() !== "");
      const tools = msg.blocks.filter((b) => b.kind === "tool");
      const changeBlocks = msg.blocks.filter((b) => b.kind === "changes");
      const deliverableBlocks = msg.blocks.filter(
        (b) => b.kind === "deliverables"
      );
      const assistantImages = msg.blocks.filter(
        (b) => b.kind === "images" && b.images.length > 0
      );
      const others = msg.blocks.filter(
        (b) => b.kind !== "text" && b.kind !== "reasoning" && b.kind !== "tool" && b.kind !== "changes" && b.kind !== "deliverables" && b.kind !== "images"
      );
      const asks = tools.filter((t) => t.questions !== void 0);
      const plainTools = tools.filter((t) => t.questions === void 0);
      for (const ask of asks) {
        flushRun();
        rows.push({ kind: "ask", html: renderTool(ask) });
      }
      if (thinks.length || others.length) {
        const r = ensureRun();
        for (const b of thinks) r.parts.push(renderBlock(b));
        for (const b of others) r.parts.push(renderBlock(b));
      }
      if (plainTools.length) ensureRun().tools.push(...plainTools);
      if (replies.length) {
        flushRun();
        const html2 = replies.map((b) => renderBlock(b)).join("\n");
        rows.push({ kind: isAnswer ? "answer" : "reply", html: html2 });
      } else if (isAnswer) {
        flushRun();
      }
      for (const ib of assistantImages) {
        flushRun();
        rows.push({ kind: "answer", html: renderBlock(ib) });
      }
      for (const cb of changeBlocks) tailRows.push({ kind: "changes", html: renderBlock(cb) });
      for (const db of deliverableBlocks) tailRows.push({ kind: "changes", html: renderBlock(db) });
    }
    flushRun();
    rows.push(...tailRows);
    const userWantsProcess = meta.reasoning === true || meta.toolCalls === true;
    const dropMiddleReplies = meta.finalAnswerOnly === true && !userWantsProcess;
    const visibleRows = dropMiddleReplies ? rows.filter((r) => r.kind === "answer" || r.kind === "ask" || r.kind === "changes") : rows;
    const processRows = visibleRows.filter((r) => r.kind === "process");
    const toolCount = processRows.reduce((n, r) => n + r.tools.length, 0);
    const hasProcess = processRows.length > 0;
    const head = turnModels.length ? `<header class="msg-head"><span class="msg-model">${turnModels.map(esc).join(" \xB7 ")}</span></header>
` : "";
    const attrs = turn.status === "open" ? ' data-status="open"' : "";
    const showDuration = meta.modelDuration !== false;
    const banner = turn.status === "open" ? renderOpenBanner(turn, meta.exportedAt, showDuration) : "";
    const renderRun = (row) => {
      const toolHtml = row.tools.map((t) => renderTool(t)).join("\n");
      const inner = [row.html, toolHtml].filter(Boolean).join("\n");
      return inner ? `<div class="turn-run">${inner}</div>` : "";
    };
    const renderRow = (row) => {
      if (row.kind === "process") return renderRun(row);
      const cls = row.kind === "answer" ? "turn-answer" : row.kind === "ask" ? "turn-ask" : row.kind === "changes" ? "turn-changes" : "turn-reply";
      return `<div class="${cls}">${row.html}</div>`;
    };
    if (meta.foldProcess !== true) {
      const flat = visibleRows.map(renderRow).filter(Boolean).join("\n");
      if (flat) body.push(`<article class="msg" data-role="assistant"${attrs}>
${head}${banner}${flat}
</article>`);
      continue;
    }
    if (!hasProcess) {
      const only = visibleRows.map(renderRow).filter(Boolean).join("\n");
      if (only) body.push(`<article class="msg" data-role="assistant"${attrs}>
${head}${banner}${only}
</article>`);
      continue;
    }
    const flow = visibleRows.map((row) => row.kind === "process" ? renderRun(row) : renderRow(row)).filter(Boolean).join("\n");
    body.push(`<article class="msg" data-role="assistant"${attrs}>
${head}${banner}${renderTurnProcessHeader(turn, toolCount, processRows.length, showDuration)}
<div class="turn-flow">
${flow}
</div>
</article>`);
  }
  if (!body.length) {
    body.push('<p class="empty-note">\u8FD9\u4E2A\u4F1A\u8BDD\u5728\u6240\u9009\u7C92\u5EA6\u4E0B\u6CA1\u6709\u53EF\u5BFC\u51FA\u7684\u5185\u5BB9\u3002</p>');
  }
  if (meta.redacted === false) warnings.push("unredacted");
  if (model.dropped.systemMessages > 0) {
    warnings.push(`dropped ${model.dropped.systemMessages} system/developer message(s)`);
  }
  if (model.dropped.injectedUserContext > 0) {
    warnings.push(`dropped ${model.dropped.injectedUserContext} injected context message(s)`);
  }
  const html = buildDocument({ model, body: body.join("\n"), meta, version, lang, stats, warnings: dedupe(warnings) });
  stats.elapsedMs = Math.round(performanceNow() - started);
  return { html, stats, warnings: dedupe(warnings) };
}
function buildDocument(input) {
  const { model, body, meta, version, lang, stats, warnings } = input;
  const title = model.title || "Untitled session";
  const exportedAt = meta.exportedAt ?? model.exportedAt;
  const metaWarnings = warnings.length ? warnings.join("; ") : "none";
  const chips = [];
  chips.push(`<span class="chip">${esc(String(stats.turns))} \u8F6E</span>`);
  chips.push(`<span class="chip">${esc(String(stats.messages))} \u6761\u6D88\u606F</span>`);
  if (stats.toolCalls) chips.push(`<span class="chip">${esc(String(stats.toolCalls))} \u6B21\u5DE5\u5177\u8C03\u7528</span>`);
  if (exportedAt !== void 0) {
    chips.push(`<span class="chip">\u5BFC\u51FA\u4E8E ${esc(formatTime(exportedAt, meta.timeZone))}</span>`);
  }
  if (meta.preset) chips.push(`<span class="chip">\u7C92\u5EA6\uFF1A${esc(presetLabel(meta.preset))}</span>`);
  if (meta.redacted === false) {
    chips.push('<span class="chip"><span class="badge warn">\u672A\u8131\u654F</span></span>');
  } else if (meta.redactions && meta.redactions > 0) {
    chips.push(`<span class="chip"><span class="badge">\u5DF2\u8131\u654F ${esc(String(meta.redactions))} \u5904</span></span>`);
  }
  const footer = buildFooter({ meta, warnings, version, stats });
  return `<!DOCTYPE html>
<html lang="${esc(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="${esc(GENERATOR)} ${esc(version)}">
<meta name="dsh-share-theme" content="${esc(THEME_VERSION)}">
<meta name="dsh-share-warnings" content="${esc(metaWarnings)}">
<meta name="dsh-share-preset" content="${esc(meta.preset ?? "unknown")}">
<meta name="dsh-share-redacted" content="${meta.redacted === false ? "false" : "true"}">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex, nofollow">
<title>${esc(title)}</title>
<style>
${themeCss()}</style>
</head>
<body>
<div class="doc">
<header class="doc-header">
<h1 class="doc-title">${esc(title)}</h1>
<div class="doc-meta">
${chips.join("\n")}
</div>
</header>
<main>
${body}
</main>
<footer class="doc-footer">
${footer}
</footer>
</div>
</body>
</html>
`;
}
function buildFooter(input) {
  const { meta, warnings, version, stats } = input;
  const lines = [];
  lines.push(`<p>\u7531 <code>${esc(GENERATOR)}</code> v${esc(version)} \u4ECE DSH \u4F1A\u8BDD\u5BFC\u51FA\uFF08\u5355\u4E00\u81EA\u5305\u542B\u6587\u4EF6\uFF0C\u79BB\u7EBF\u53EF\u7528\uFF0C\u4E0D\u542B\u811A\u672C\u3001\u4E0D\u52A0\u8F7D\u4EFB\u4F55\u5916\u90E8\u8D44\u6E90\uFF09\u3002</p>`);
  if (meta.redacted === false) {
    lines.push("<p><strong>\u672C\u6587\u4EF6\u672A\u7ECF\u8131\u654F</strong>\uFF1A\u5305\u542B\u539F\u59CB\u6587\u672C\uFF0C\u5206\u4EAB\u524D\u8BF7\u81EA\u884C\u68C0\u67E5\u662F\u5426\u542B\u5BC6\u94A5\u3001\u5185\u7F51\u5730\u5740\u7B49\u654F\u611F\u4FE1\u606F\u3002</p>");
  } else {
    lines.push("<p>\u5DF2\u6309 best-effort \u89C4\u5219\u8131\u654F\uFF08API Key\u3001\u4EE4\u724C\u3001\u79C1\u94A5\u3001\u90AE\u7BB1\u3001\u5185\u7F51 IP\u3001\u7EDD\u5BF9\u8DEF\u5F84\uFF09\u3002\u81EA\u52A8\u8131\u654F\u53EF\u80FD\u6F0F\u5224\uFF0C\u5206\u4EAB\u524D\u4ECD\u5EFA\u8BAE\u901A\u8BFB\u3002</p>");
  }
  const notable = warnings.filter((w) => w !== "unredacted");
  if (notable.length) {
    lines.push("<ul>");
    for (const w of notable) lines.push(`<li>${esc(w)}</li>`);
    lines.push("</ul>");
  }
  lines.push(`<p>\u7EDF\u8BA1\uFF1A${esc(String(stats.turns))} \u8F6E / ${esc(String(stats.messages))} \u6761\u6D88\u606F / ${esc(String(stats.toolCalls))} \u6B21\u5DE5\u5177\u8C03\u7528\u3002</p>`);
  return lines.join("\n");
}
function renderOpenBanner(turn, now, showDuration) {
  const elapsed = showDuration && turn.startedAt !== void 0 && now !== void 0 && now > turn.startedAt ? formatElapsed(now - turn.startedAt) : void 0;
  const time = elapsed === void 0 ? "" : `<span class="open-elapsed">\u5DF2\u7528 ${esc(elapsed)}</span>`;
  return `<div class="turn-open" role="note"><span class="open-dot"></span><span class="open-text">\u8FDB\u884C\u4E2D</span>${time}<span class="open-note">\u5BFC\u51FA\u65F6\u7684\u5FEB\u7167</span></div>
`;
}
function formatElapsed(ms) {
  const total = Math.max(0, Math.floor(ms / 1e3));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes > 0 ? `${minutes} \u5206 ${seconds} \u79D2` : `${seconds} \u79D2`;
}
function renderTurnProcessHeader(turn, toolCount, runCount, showDuration = true) {
  const stopped = turn.endReason === "aborted" || turn.endReason === "interrupted";
  const failed = turn.endReason === "error";
  const elapsed = showDuration && turn.startedAt !== void 0 && turn.endedAt !== void 0 ? Math.max(1e3, turn.endedAt - turn.startedAt) : void 0;
  const duration = elapsed === void 0 || stopped || failed ? void 0 : formatDuration(elapsed);
  const label = [];
  if (stopped) label.push("\u5DF2\u4E2D\u65AD");
  else if (failed) label.push("\u51FA\u9519");
  else if (duration === void 0) label.push("\u5DF2\u5B8C\u6210");
  else {
    label.push("\u5DF2\u5B8C\u6210\uFF0C\u7528\u65F6 ");
    for (const part of duration) {
      label.push(part.numeric ? `<span class="tp-num">${esc(part.text)}</span>` : esc(part.text));
    }
  }
  const forced = turn.status === "open" || stopped || failed;
  const openAttr = forced ? " open" : "";
  const status = stopped ? "stopped" : failed ? "failed" : turn.status === "open" ? "open" : "completed";
  const dataAttrs = [
    ` data-status="${status}"`,
    toolCount > 0 ? ` data-tools="${toolCount}"` : "",
    runCount > 1 ? ` data-runs="${runCount}"` : ""
  ].join("");
  return `<details class="turn-process"${dataAttrs}${openAttr}>
<summary><span class="tp-label">${label.join("")}</span><span class="tp-chevron"></span></summary>
</details>`;
}
function formatDuration(ms) {
  const total = Math.max(0, Math.floor(ms / 1e3));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const seconds = total % 60;
  const parts = [];
  if (hours > 0) parts.push({ text: String(hours), numeric: true }, { text: "\u5C0F\u65F6", numeric: false });
  if (total >= 60) parts.push({ text: String(minutes), numeric: true }, { text: "\u5206", numeric: false });
  parts.push({ text: String(seconds), numeric: true }, { text: "\u79D2", numeric: false });
  return parts;
}
function renderUserMessage(msg) {
  const parts = [];
  const textBlocks = msg.blocks.filter((b) => b.kind === "text");
  const fileBlocks = msg.blocks.filter((b) => b.kind === "files");
  const imageBlocks = msg.blocks.filter((b) => b.kind === "images");
  for (const block of textBlocks) {
    if (block.kind === "text") {
      parts.push(`<div class="bubble">${esc(block.md)}</div>`);
    }
  }
  for (const block of imageBlocks) {
    if (block.kind === "images") {
      const html = renderImages(block.images);
      if (html) parts.push(`<div class="user-media">${html}</div>`);
    }
  }
  for (const block of fileBlocks) {
    if (block.kind === "files") parts.push(renderFiles(block.files));
  }
  return `<article class="msg" data-role="user">
${parts.join("\n")}
</article>`;
}
function renderBlock(block) {
  switch (block.kind) {
    case "text":
      return `<div class="md">${renderMarkdown(block.md)}</div>`;
    case "reasoning":
      return renderDetails({
        kind: "reasoning",
        summary: "\u601D\u8003\u8FC7\u7A0B",
        body: `<div class="md">${renderMarkdown(block.text)}</div>`
      });
    case "tool":
      return renderTool(block);
    case "retrieval":
      return renderRetrieval(block);
    case "research":
      return renderDetails({
        kind: "research",
        summary: "\u6DF1\u5EA6\u7814\u7A76\u8FC7\u7A0B",
        name: block.title,
        status: block.status,
        body: `<div class="md">${renderMarkdown(block.text)}</div>`
      });
    case "files":
      return renderFiles(block.files);
    case "changes":
      return renderChanges(block);
    case "deliverables":
      return renderDeliverables(block);
    case "images":
      return renderImages(block.images);
  }
}
function renderDetails(input) {
  const statusAttr = input.status ? ` data-status="${esc(input.status)}"` : "";
  const nameHtml = input.name ? `<span class="sum-name">${esc(input.name)}</span>` : "";
  return `<details class="process" data-kind="${esc(input.kind)}">
<summary><span class="sum-text">${esc(input.summary)}</span>${nameHtml}${statusDot(input.status)}</summary>
<div class="process-body">
${input.body}
</div>
</details>`;
}
function statusDot(status) {
  if (!status || status === "ok") return "";
  if (status === "error") return '<span class="sum-state" data-status="error">\u5931\u8D25</span>';
  if (status === "pending") return '<span class="sum-state" data-status="pending">\u672A\u5B8C\u6210</span>';
  return "";
}
function renderTool(block) {
  if (block.questions?.length) return renderAskedQuestions(block);
  const summaryText = toolSummary(block);
  const body = [];
  if (block.argsFields?.length) {
    const rows = block.argsFields.map((f) => `<dt>${esc(f.key)}</dt><dd>${esc(f.value)}</dd>`).join("");
    body.push(`<dl class="kv">${rows}</dl>`);
  } else if (block.args) {
    body.push(`<pre class="out">${esc(block.args)}</pre>`);
  }
  if (block.result !== void 0) {
    if (block.result.trim()) {
      body.push(`<pre class="out">${esc(block.result)}</pre>`);
    } else {
      body.push('<div class="trunc-note">\uFF08\u65E0\u8F93\u51FA\uFF09</div>');
    }
    if (block.truncated) {
      body.push('<div class="trunc-note">\u5185\u5BB9\u5DF2\u6309\u6240\u9009\u7C92\u5EA6\u622A\u65AD</div>');
    }
  } else if (block.status === "pending") {
    body.push('<div class="trunc-note">\u4F1A\u8BDD\u5BFC\u51FA\u65F6\u8BE5\u8C03\u7528\u5C1A\u672A\u8FD4\u56DE</div>');
  }
  const stateText = block.status === "error" ? "\u5931\u8D25" : block.status === "pending" ? "\u672A\u5B8C\u6210" : "";
  const imageHtml = block.resultImageData?.length ? renderImages(block.resultImageData) : "";
  return `<details class="process" data-kind="tool" data-tool="${esc(block.name)}">
<summary><span class="sum-name">${esc(block.name)}</span><span class="sum-dot"></span><span class="sum-text">${esc(summaryText)}</span>${stateText ? `<span class="sum-state" data-status="${esc(block.status)}">${esc(stateText)}</span>` : ""}</summary>
<div class="process-body">
${body.join("\n")}
${imageHtml}
</div>
</details>`;
}
function renderAskedQuestions(block) {
  const questions = block.questions ?? [];
  const answers = new Map((block.answers ?? []).map((a) => [a.id, a]));
  const head = questions[0];
  const summaryText = head === void 0 ? "" : questions.length === 1 ? head.question ?? "" : head.header ?? head.question ?? "";
  const interrupted = block.status === "error";
  const pending = block.answers === void 0 && !interrupted;
  const state = interrupted ? "interrupted" : pending ? "pending" : "answered";
  const items = questions.map((q) => {
    const a = answers.get(q.id);
    const chosen = a === void 0 ? [] : a.selected;
    const lines = [];
    if (a?.custom !== void 0) lines.push(a.custom);
    for (const label of chosen) lines.push(label);
    const dd = lines.length ? lines.map((line) => `<span class="ask-answer-line">${esc(line)}</span>`).join("") : `<span class="ask-skipped">\u672A\u56DE\u7B54</span>`;
    const dt = q.header ? `<span class="ask-header">${esc(q.header)}</span><span class="ask-question">${esc(q.question)}</span>` : `<span class="ask-question">${esc(q.question)}</span>`;
    return `<div class="ask-item"><dt class="ask-dt">${dt}</dt><dd class="ask-dd">${dd}</dd></div>`;
  }).join("\n");
  const body = pending || interrupted ? `<p class="ask-verdict">${interrupted ? "\u672C\u8F6E\u5DF2\u4E2D\u65AD\uFF0C\u672A\u63D0\u4EA4\u56DE\u7B54" : "\u7B49\u5F85\u56DE\u7B54"}</p>
<ul class="ask-question-list">
${questions.map((q) => `<li class="ask-list-item">${esc(q.question)}</li>`).join("\n")}
</ul>` : `<dl class="ask-list">
${items}
</dl>`;
  return `<div class="ask-row" data-tool="ask_user_question" data-state="${state}">
<details class="ask-disclosure">
<summary><span class="ask-icon" aria-hidden="true"></span><span class="ask-title">\u63D0\u95EE</span><span class="ask-sep" aria-hidden="true"></span><span class="ask-summary">${esc(summaryText)}</span><span class="ask-chevron"></span></summary>
<div class="ask-body">
<div class="ask-card">
${body}
</div>
</div>
</details>
</div>`;
}
function toolSummary(block) {
  const fields = block.argsFields ?? [];
  const preferred = ["description", "command", "file_path", "path", "pattern", "query", "url", "name", "prompt", "code"];
  for (const key of preferred) {
    const hit = fields.find((f) => f.key === key);
    if (hit && hit.value.trim()) return firstLine(hit.value, 110);
  }
  if (fields.length) {
    const first = fields[0];
    if (first && first.value.trim()) return firstLine(first.value, 110);
  }
  if (block.args) return firstLine(block.args, 110);
  return "";
}
function firstLine(text, max) {
  const line = text.split("\n").find((l) => l.trim())?.trim() ?? "";
  return line.length > max ? `${line.slice(0, max)}\u2026` : line;
}
function renderRetrieval(block) {
  const items = block.items.map((item) => {
    const href = item.url ? safeHref(item.url) : null;
    const titleHtml = href ? `<a href="${esc(href)}" class="ext" rel="noopener noreferrer" target="_blank">${esc(item.title)}</a>` : esc(item.title);
    const siteHtml = item.site ? `<div class="result-site">${esc(item.site)}</div>` : "";
    const snippetHtml = item.snippet ? `<div class="result-snippet">${esc(item.snippet)}</div>` : "";
    return `<li class="result"><div class="result-title">${titleHtml}</div>${siteHtml}${snippetHtml}</li>`;
  }).join("\n");
  const body = items ? `<ul class="results">${items}</ul>` : `<div class="md">${renderMarkdown(block.raw ?? "\uFF08\u65E0\u7ED3\u679C\uFF09")}</div>`;
  return renderDetails({
    kind: "retrieval",
    summary: block.query ? `\u68C0\u7D22\uFF1A${block.query}` : `\u68C0\u7D22\u7ED3\u679C\uFF08${block.items.length} \u6761\uFF09`,
    name: `${block.items.length} \u6761`,
    body
  });
}
function renderFiles(files) {
  const cards = files.map((f) => {
    const size = f.bytes !== void 0 ? formatBytes(f.bytes) : "";
    const meta = [f.type, size].filter(Boolean).join(" ");
    return `<div class="file-card"><span class="file-type">${esc(f.type.slice(0, 4))}</span><span class="file-body"><span class="file-name">${esc(basename(f.name))}</span><span class="file-meta">${esc(meta)}</span></span></div>`;
  }).join("");
  return `<div class="files">${cards}</div>`;
}
function renderImages(images) {
  if (!images.length) return "";
  const ids = [];
  const thumbs = images.map((img) => {
    const id = nextImageId();
    ids.push(id);
    const ratio = img.width > 0 ? img.height / img.width : 1;
    const w = img.width;
    const h = Math.max(1, Math.round(w * ratio));
    const alt = img.name ? esc(img.name) : "\u56FE\u7247";
    return `<a class="img-thumb" href="#${id}" title="${alt}"><img src="${img.thumb}" width="${w}" height="${h}" alt="${alt}" loading="lazy"></a>`;
  }).join("\n");
  const lightboxes = images.map((img, index) => {
    const src = img.full ?? img.thumb;
    const label = img.name ? esc(img.name) : `\u56FE\u7247 ${String(index + 1)}`;
    return `<div class="img-lightbox" id="${ids[index]}"><a class="lb-close" href="#img-closed" aria-label="\u5173\u95ED">\xD7</a><img src="${src}" alt="${label}"><div class="lb-caption">${label}</div></div>`;
  }).join("\n");
  return `<div class="images">
${thumbs}
</div>
${lightboxes}`;
}
var imageCounter = 0;
function nextImageId() {
  imageCounter += 1;
  return `img-${String(imageCounter)}`;
}
var changeCounter = 0;
function resetDomIds() {
  imageCounter = 0;
  changeCounter = 0;
}
function renderDeliverables(block) {
  const lightboxes = [];
  const cards = block.files.map((f) => {
    const name = basename(f.path);
    const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toUpperCase().slice(0, 8) : "FILE";
    const desc = f.description ? `<span class="dl-desc">${esc(f.description)}</span>` : "";
    const missing = f.imageMissing ? `<span class="dl-missing">${esc(f.imageMissing)}</span>` : "";
    const body = `<span class="dl-body"><span class="dl-name">${esc(name)}</span>${desc}${missing}</span>`;
    if (f.image) {
      const id = nextImageId();
      lightboxes.push(
        `<div class="img-lightbox" id="${esc(id)}"><a class="lb-close" href="#img-closed" aria-label="\u5173\u95ED">\xD7</a><img src="${f.image.full ?? f.image.thumb}" alt="${esc(name)}"><div class="lb-caption">${esc(name)}</div></div>`
      );
      return `<a class="dl-card dl-card-image" href="#${esc(id)}" title="${esc(f.path)}"><span class="dl-thumb"><img src="${f.image.thumb}" alt="${esc(name)}" loading="lazy"></span>${body}</a>`;
    }
    return `<div class="dl-card" title="${esc(f.path)}"><span class="dl-icon">${esc(ext)}</span>${body}</div>`;
  }).join("\n");
  return `<div class="deliverables">
${cards}
</div>
${lightboxes.join("\n")}`;
}
function renderChanges(block) {
  const counts = `<span class="chg-added">+${block.added}</span><span class="chg-deleted">-${block.deleted}</span>`;
  const single = block.total === 1 ? block.files[0] : void 0;
  const title = single ? `\u5DF2\u7F16\u8F91 ${basename(single.display)}` : `\u5DF2\u7F16\u8F91 ${block.total} \u4E2A\u6587\u4EF6`;
  const uid = `diff-${changeCounter++}`;
  const drawers = [];
  const rows = block.files.map((f, index) => {
    const stat2 = f.binary === true ? '<span class="chg-note">\u4E8C\u8FDB\u5236</span>' : f.oversized === true ? '<span class="chg-note">\u8FC7\u5927</span>' : `<span class="chg-added">+${f.added}</span><span class="chg-deleted">-${f.deleted}</span>`;
    const diff = block.diffs?.get(index);
    if (!diff) {
      return `<li class="chg-row" data-no-diff><span class="chg-path">${esc(f.display)}</span><span class="chg-stat">${stat2}</span></li>`;
    }
    const id = `${uid}-${index}`;
    drawers.push(renderDiffDrawer(id, f, diff));
    return `<li class="chg-row"><a class="chg-link" href="#${esc(id)}"><span class="chg-path">${esc(f.display)}</span><span class="chg-stat">${stat2}</span></a></li>`;
  }).join("\n");
  const more = block.total > block.files.length ? `<li class="chg-row chg-more">\u53E6\u6709 ${block.total - block.files.length} \u4E2A\u6587\u4EF6\u672A\u5217\u51FA</li>` : "";
  const missingNote = block.files.length > 0 && drawers.length === 0 && block.diffs === void 0 ? '<p class="chg-note-line">diff \u660E\u7EC6\u672A\u968F\u4F1A\u8BDD\u4FDD\u7559\uFF08DSH \u91CD\u542F\u540E\u65E7\u4F1A\u8BDD\u7684\u6539\u52A8\u8BB0\u5F55\u4F1A\u4E22\u5931\uFF09\uFF0C\u53EA\u80FD\u770B\u5230\u589E\u5220\u884C\u6570\u3002</p>' : block.files.length > drawers.length ? '<p class="chg-note-line">\u90E8\u5206\u6587\u4EF6\u6CA1\u6709 diff \u660E\u7EC6\uFF0C\u70B9\u51FB\u65E0\u9884\u89C8\u3002</p>' : "";
  return `<details class="changes">
<summary><span class="chg-title">${esc(title)}</span>${counts}</summary>
<div class="chg-body">
<ul class="chg-list">
${rows}
${more}
</ul>
${missingNote}
</div>
</details>
${drawers.join("\n")}`;
}
function renderDiffDrawer(id, file, diff) {
  const closeHref = "#diff-closed";
  let body;
  if (diff.kind === "binary") {
    body = '<p class="dif-empty">\u4E8C\u8FDB\u5236\u6587\u4EF6\uFF0C\u65E0\u6CD5\u9010\u884C\u5BF9\u6BD4\u3002</p>';
  } else if (diff.kind === "oversized") {
    body = '<p class="dif-empty">\u6587\u4EF6\u8FC7\u5927\uFF0C\u672A\u505A\u9010\u884C\u5BF9\u6BD4\u3002</p>';
  } else if (!diff.hunks?.length) {
    body = diff.before === false ? '<p class="dif-empty">\u65B0\u589E\u6587\u4EF6\uFF08\u5185\u5BB9\u4E3A\u7A7A\u6216\u65E0\u6CD5\u5BF9\u6BD4\uFF09\u3002</p>' : diff.after === false ? '<p class="dif-empty">\u5220\u9664\u8BE5\u6587\u4EF6\uFF08\u5185\u5BB9\u4E3A\u7A7A\u6216\u65E0\u6CD5\u5BF9\u6BD4\uFF09\u3002</p>' : '<p class="dif-empty">\u4E24\u4FA7\u5185\u5BB9\u76F8\u540C\uFF0C\u6CA1\u6709\u5DEE\u5F02\u3002</p>';
  } else {
    body = renderHunks(diff.hunks, diff.coarse === true);
  }
  const stat2 = diff.kind === "text" ? `<span class="chg-added">+${file.added}</span><span class="chg-deleted">-${file.deleted}</span>` : "";
  return `<aside class="dif-drawer" id="${esc(id)}" role="dialog" aria-label="${esc(file.display)} \u7684\u6539\u52A8">
<div class="dif-head">
<span class="dif-path">${esc(file.display)}</span>
<span class="dif-stat">${stat2}</span>
<a class="dif-close" href="${closeHref}" aria-label="\u5173\u95ED">\xD7</a>
</div>
<div class="dif-body">
${body}
</div>
</aside>`;
}
function renderHunks(hunks, coarse) {
  const parts = [];
  for (const hunk of hunks) {
    let oldNo = hunk.oldStart;
    let newNo = hunk.newStart;
    const rows = hunk.lines.map((line) => {
      const mark = line.charAt(0);
      const text = line.slice(1);
      const isAdd = mark === "+";
      const isDel = mark === "-";
      const oldCell = isAdd ? "" : String(oldNo);
      const newCell = isDel ? "" : String(newNo);
      if (!isAdd) oldNo += 1;
      if (!isDel) newNo += 1;
      const kind = isAdd ? "add" : isDel ? "del" : "ctx";
      return `<tr class="dif-line" data-kind="${kind}"><td class="dif-no">${oldCell}</td><td class="dif-no">${newCell}</td><td class="dif-text"><span class="dif-mark">${esc(mark === " " ? "" : mark)}</span>${esc(text)}</td></tr>`;
    }).join("\n");
    parts.push(`<table class="dif-hunk"><tbody>
${rows}
</tbody></table>`);
  }
  const note = coarse ? '<p class="dif-empty">\u9010\u884C\u5BF9\u6BD4\u8D85\u65F6\uFF0C\u4EE5\u4E0B\u6309\u6574\u6587\u4EF6\u66FF\u6362\u5C55\u793A\u3002</p>' : "";
  return `${note}${parts.join("\n")}`;
}
function basename(name) {
  const parts = name.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] ?? name : name;
}
function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
function presetLabel(preset) {
  switch (preset) {
    case "conversation":
      return "\u5BF9\u8BDD";
    case "process":
      return "\u8FC7\u7A0B";
    case "full":
      return "\u5B8C\u6574";
    default:
      return preset;
  }
}
function formatTime(epochMs, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat("sv-SE", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      ...timeZone ? { timeZone } : {}
    }).formatToParts(new Date(epochMs));
    const get = (type) => parts.find((p) => p.type === type)?.value ?? "";
    const date = `${get("year")}-${get("month")}-${get("day")}`;
    const time = `${get("hour")}:${get("minute")}`;
    const zone = timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
    return `${date} ${time} (${zone})`;
  } catch {
    return new Date(epochMs).toISOString().replace("T", " ").slice(0, 16) + " (UTC)";
  }
}
function performanceNow() {
  const perf = globalThis.performance;
  return perf && typeof perf.now === "function" ? perf.now() : Date.now();
}
function dedupe(items) {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const item of items) {
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}
function shareFilename(model, at, timeZone) {
  const slug = slugify(model.title).slice(0, 40) || "session";
  const id8 = (model.id || "unknown").replace(/^session-/, "").slice(0, 8) || "unknown";
  const stamp = filenameStamp(at, timeZone);
  return `share-${slug}-${id8}-${stamp}.html`;
}
function slugify(title) {
  return title.normalize("NFKC").replace(/[\\/:*?"<>|\s]+/g, "-").replace(/[^\p{L}\p{N}-]+/gu, "").replace(/-+/g, "-").replace(/^-|-$/g, "").toLowerCase();
}
function filenameStamp(epochMs, timeZone) {
  const parts = new Intl.DateTimeFormat("sv-SE", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    ...timeZone ? { timeZone } : {}
  }).formatToParts(new Date(epochMs));
  const get = (type) => parts.find((p) => p.type === type)?.value ?? "00";
  return `${get("year")}${get("month")}${get("day")}-${get("hour")}${get("minute")}`;
}

// src/host/index.ts
var VERSION = "0.7.1";
function exportSession(input) {
  const preset = input.preset ?? "conversation";
  const opts = shareOptions(preset, input.options ?? {});
  const exportedAt = input.exportedAt;
  const model = project(input.events, {
    ...input.projectOptions ?? {},
    exportedAt,
    ...input.projectOptions?.title ? { title: input.projectOptions.title } : {}
  });
  const { model: pruned, stats: policy } = applySharePolicy(model, opts);
  const redacted = opts.redact ? redact(pruned, input.redactOptions ?? {}) : { model: pruned, stats: { hits: {}, total: 0, mode: input.redactOptions?.mode ?? "mask" } };
  const warnings = [];
  if (policy.truncated > 0) warnings.push(`${policy.truncated} block(s) truncated by share policy`);
  if (!opts.redact) warnings.push("unredacted");
  const render = renderHtml(redacted.model, {
    ...input.meta ?? {},
    version: VERSION,
    preset,
    redactions: redacted.stats.total,
    redacted: opts.redact,
    exportedAt,
    warnings,
    // 三个「形态」开关由 include 决定，**放在 meta 之后**：调用方不该通过
    // meta 绕过策略层直接改形态，否则界面开关与产物又会对不上。
    finalAnswerOnly: opts.include.finalAnswerOnly,
    foldProcess: opts.include.foldProcess,
    // 耗时归「模型信息」：modelDuration 已由 normalizeInclude 收敛成 modelMeta。
    modelDuration: opts.include.modelDuration,
    // 对话档的「只留最终答案」要能被用户的显式选择覆盖，
    // 所以把这两个开关一并交给渲染层判定（见 html.ts 的 visibleRows）。
    reasoning: opts.include.reasoning,
    toolCalls: opts.include.toolCalls
  });
  return {
    html: render.html,
    filename: shareFilename(redacted.model, exportedAt, input.meta?.timeZone),
    model,
    policy,
    redaction: redacted.stats,
    render: render.stats,
    warnings: render.warnings
  };
}

// src/host/session.ts
import { readFile, stat } from "node:fs/promises";

// src/host/contract.ts
var PRESETS = ["conversation", "process", "full"];
var ContractError = class extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.name = "ContractError";
    this.code = code;
  }
};
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function rejectUnknown(prefix, input, allowed) {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) {
      throw new ContractError("unknown-field", `${prefix} \u4E0D\u63A5\u53D7\u5B57\u6BB5 "${key}"\uFF08\u5141\u8BB8\uFF1A${allowed.join(", ")}\uFF09`);
    }
  }
}
function optionalBoolean(prefix, input, key) {
  const value = input[key];
  if (value === void 0) return void 0;
  if (typeof value !== "boolean") throw new ContractError("bad-type", `${prefix}.${key} \u5FC5\u987B\u662F\u5E03\u5C14\u503C`);
  return value;
}
function optionalCount(prefix, input, key, max) {
  const value = input[key];
  if (value === void 0) return void 0;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > max) {
    throw new ContractError("bad-range", `${prefix}.${key} \u5FC5\u987B\u662F 0..${max} \u4E4B\u95F4\u7684\u6574\u6570`);
  }
  return value;
}
var INCLUDE_KEYS = [
  "reasoning",
  "retrieval",
  "toolCalls",
  "toolResults",
  "toolArgumentChars",
  "toolResultChars",
  "files",
  "deepResearch",
  "modelMeta",
  "images",
  "foldProcess",
  "finalAnswerOnly"
];
var REQUEST_KEYS = [
  "sessionId",
  "preset",
  "turns",
  "include",
  "redact",
  "redactMode",
  "redactEmail",
  "redactInternalIp"
];
var MAX_TURNS = 1e4;
var MAX_ARG_CHARS = 1e5;
function parseRenderRequest(raw) {
  if (!isRecord(raw)) throw new ContractError("bad-shape", "\u8BF7\u6C42\u5FC5\u987B\u662F\u4E00\u4E2A\u5BF9\u8C61");
  rejectUnknown("\u8BF7\u6C42", raw, REQUEST_KEYS);
  const sessionId = raw.sessionId;
  if (typeof sessionId !== "string" || !sessionId.trim()) {
    throw new ContractError("bad-session", "sessionId \u5FC5\u987B\u662F\u975E\u7A7A\u5B57\u7B26\u4E32");
  }
  if (!/^(?:session-)?[A-Za-z0-9_-]{8,128}$/.test(sessionId)) {
    throw new ContractError("bad-session", "sessionId \u5F62\u6001\u975E\u6CD5");
  }
  const preset = raw.preset;
  if (typeof preset !== "string" || !PRESETS.includes(preset)) {
    throw new ContractError("bad-preset", `preset \u5FC5\u987B\u662F ${PRESETS.join(" / ")} \u4E4B\u4E00`);
  }
  let turns;
  if (raw.turns !== void 0) {
    if (raw.turns === null) {
      turns = null;
    } else if (Array.isArray(raw.turns)) {
      if (raw.turns.length > MAX_TURNS) throw new ContractError("bad-turns", `turns \u6700\u591A ${MAX_TURNS} \u9879`);
      for (const t of raw.turns) {
        if (typeof t !== "number" || !Number.isInteger(t) || t < 1) {
          throw new ContractError("bad-turns", "turns \u53EA\u80FD\u5305\u542B >= 1 \u7684\u6574\u6570");
        }
      }
      turns = [...new Set(raw.turns)].sort((a, b) => a - b);
    } else {
      throw new ContractError("bad-turns", "turns \u5FC5\u987B\u662F\u6574\u6570\u6570\u7EC4\u6216 null");
    }
  }
  let include;
  if (raw.include !== void 0) {
    if (!isRecord(raw.include)) throw new ContractError("bad-include", "include \u5FC5\u987B\u662F\u5BF9\u8C61");
    rejectUnknown("include", raw.include, INCLUDE_KEYS);
    include = {};
    for (const key of [
      "reasoning",
      "retrieval",
      "toolCalls",
      "toolResults",
      "files",
      "deepResearch",
      "modelMeta",
      "images",
      "foldProcess",
      "finalAnswerOnly"
    ]) {
      const value = optionalBoolean("include", raw.include, key);
      if (value !== void 0) include[key] = value;
    }
    const argChars = optionalCount("include", raw.include, "toolArgumentChars", MAX_ARG_CHARS);
    if (argChars !== void 0) include.toolArgumentChars = argChars;
    const resChars = optionalCount("include", raw.include, "toolResultChars", MAX_ARG_CHARS);
    if (resChars !== void 0) include.toolResultChars = resChars;
    if (include.images === true && include.files === false) include.images = false;
  }
  const redact2 = optionalBoolean("\u8BF7\u6C42", raw, "redact");
  const redactEmail = optionalBoolean("\u8BF7\u6C42", raw, "redactEmail");
  const redactInternalIp = optionalBoolean("\u8BF7\u6C42", raw, "redactInternalIp");
  let redactMode;
  if (raw.redactMode !== void 0) {
    if (raw.redactMode !== "mask" && raw.redactMode !== "mask-hash") {
      throw new ContractError("bad-redact-mode", "redactMode \u5FC5\u987B\u662F mask \u6216 mask-hash");
    }
    redactMode = raw.redactMode;
  }
  const request = { sessionId, preset };
  if (turns !== void 0) request.turns = turns;
  if (include !== void 0 && Object.keys(include).length) request.include = include;
  if (redact2 !== void 0) request.redact = redact2;
  if (redactMode !== void 0) request.redactMode = redactMode;
  if (redactEmail !== void 0) request.redactEmail = redactEmail;
  if (redactInternalIp !== void 0) request.redactInternalIp = redactInternalIp;
  return request;
}
function parseCapabilitiesRequest(raw) {
  if (raw === void 0 || raw === null) return {};
  if (!isRecord(raw)) throw new ContractError("bad-shape", "capabilities \u4E0D\u63A5\u53D7\u53C2\u6570");
  const keys = Object.keys(raw);
  if (keys.length > 0) {
    throw new ContractError("bad-shape", `capabilities \u4E0D\u63A5\u53D7\u53C2\u6570\uFF08\u6536\u5230\uFF1A${keys.join(", ")}\uFF09`);
  }
  return {};
}
function errorResponse(error) {
  if (error instanceof ContractError) {
    return { __error: true, code: error.code, message: error.message };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { __error: true, code: "internal", message };
}

// src/host/session.ts
var MAX_HTML_BYTES = 8 * 1024 * 1024;
var MAX_EVENTS = 2e5;
async function renderForRequest(ctx, rawRequest, options = {}) {
  try {
    const request = parseRenderRequest(rawRequest);
    const now = options.now ?? Date.now;
    const timeZone = options.timeZone ?? defaultTimeZone();
    const snapshot = await ctx.sessionQuery.readSession(request.sessionId);
    const events = toRawEvents(snapshot);
    let title;
    try {
      const snapshotTitle = await ctx.sessionQuery.readTitle?.(request.sessionId);
      const value = snapshotTitle?.title;
      if (value && typeof value === "string" && value.trim()) title = value.trim();
    } catch {
    }
    const truncatedEvents = events.length > MAX_EVENTS ? events.slice(0, MAX_EVENTS) : events;
    const warnings = [];
    if (truncatedEvents.length < events.length) {
      warnings.push(`\u4F1A\u8BDD\u4E8B\u4EF6\u8FC7\u591A\uFF0C\u4EC5\u5BFC\u51FA\u524D ${MAX_EVENTS} \u6761\uFF08\u5171 ${events.length} \u6761\uFF09`);
    }
    const changes = await collectChanges(ctx, request.sessionId, truncatedEvents);
    const include = shareOptions(request.preset, {
      ...request.turns !== void 0 ? { turns: request.turns } : {},
      ...request.include ? { include: request.include } : {},
      ...request.redact !== void 0 ? { redact: request.redact } : {}
    }).include;
    const wantImages = include.images;
    let images = [];
    let deliverableImages = /* @__PURE__ */ new Map();
    if (wantImages) {
      const preview = project(truncatedEvents, {});
      const refs = collectImageRefs(preview);
      if (refs.length) images = await collectImages(ctx, refs);
      const deliverableBlocks = [...iterDeliverables(preview)];
      if (deliverableBlocks.length) {
        await attachDeliverableImages(ctx, deliverableBlocks);
        for (const block of deliverableBlocks) {
          for (const file of block.files) {
            if (file.image) deliverableImages.set(file.path, file.image);
          }
        }
      }
    }
    const out = exportSession({
      events: truncatedEvents,
      preset: request.preset,
      // 把解算后的 include 原样交给内核：exportSession 会再归一化一次（幂等），
      // 但派生值（images / modelDuration）与档位语义在这里就已经定稿，
      // 不会出现「抓图时按开、渲染时按关」这种两套判定。
      options: {
        ...request.turns !== void 0 ? { turns: request.turns } : {},
        include,
        ...request.redact !== void 0 ? { redact: request.redact } : {}
      },
      redactOptions: {
        mode: request.redactMode ?? "mask",
        email: request.redactEmail ?? true,
        internalIp: request.redactInternalIp ?? true
      },
      projectOptions: {
        sessionId: request.sessionId,
        ...title ? { title } : {},
        // images 是数组，projectOptions.images 要的是 Map —— 这里必须转换。
        // 直接传数组会让 project 里的 imageMap.get() 抛 TypeError。
        ...images.length ? { images: new Map(images.map((i) => [i.key, i])) } : {},
        ...deliverableImages.size ? { deliverableImages } : {},
        ...changes.size ? { changes } : {}
      },
      meta: { timeZone },
      exportedAt: now()
    });
    const bytes = Buffer.byteLength(out.html, "utf8");
    if (bytes > MAX_HTML_BYTES) {
      throw new Error(`\u4EA7\u7269 ${(bytes / 1024 / 1024).toFixed(1)}MB \u8D85\u8FC7 ${MAX_HTML_BYTES / 1024 / 1024}MB \u4E0A\u9650\uFF0C\u8BF7\u6539\u7528\u66F4\u5C0F\u7684\u7C92\u5EA6\u6216\u51CF\u5C11\u8F6E\u6B21`);
    }
    return {
      filename: out.filename,
      html: out.html,
      stats: {
        turns: out.render.turns,
        messages: out.render.messages,
        toolCalls: out.render.toolCalls,
        bytes,
        elapsedMs: out.render.elapsedMs
      },
      warnings: [...warnings, ...out.warnings],
      redaction: {
        total: out.redaction.total,
        mode: out.redaction.mode,
        hits: out.redaction.hits
      }
    };
  } catch (error) {
    return errorResponse(error);
  }
}
function capabilitiesForRequest(rawRequest) {
  try {
    parseCapabilitiesRequest(rawRequest);
  } catch (error) {
    return errorResponse(error);
  }
  const include = presetInclude("full");
  return {
    version: VERSION,
    presets: ["conversation", "process", "full"],
    includeKeys: Object.keys(include).filter((key) => key !== "fileBytes"),
    limits: { maxTurns: 1e4, maxArgChars: MAX_ARG_CHARS },
    fileBytes: false
  };
}
var SUMMARY_MAX = 80;
function oneLine(text, max) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max - 1) + "\u2026" : flat;
}
function userSummary(turn) {
  const blocks = turn.user?.blocks ?? [];
  for (const block of blocks) {
    if (block.kind === "text" && block.md.trim()) {
      return oneLine(block.md, SUMMARY_MAX);
    }
  }
  return "";
}
function countToolCalls(turn) {
  let n = 0;
  for (const message of turn.assistants) {
    for (const block of message.blocks) {
      if (block.kind === "tool") n += 1;
    }
  }
  return n;
}
async function turnSummariesForRequest(ctx, rawRequest, _options = {}) {
  try {
    const request = parseRenderRequest({ ...rawRequest, preset: "full" });
    const snapshot = await ctx.sessionQuery.readSession(request.sessionId);
    const events = toRawEvents(snapshot);
    const truncated = events.length > MAX_EVENTS ? events.slice(0, MAX_EVENTS) : events;
    const model = project(truncated, { sessionId: request.sessionId });
    const turns = model.turns.map((turn) => {
      const summary = {
        index: turn.index,
        summary: userSummary(turn),
        assistants: turn.assistants.length,
        toolCalls: countToolCalls(turn)
      };
      if (turn.user?.at !== void 0) summary.at = turn.user.at;
      return summary;
    });
    return { turns, total: model.turns.length };
  } catch (error) {
    return errorResponse(error);
  }
}
function toRawEvents(snapshot) {
  const events = Array.isArray(snapshot.events) ? snapshot.events : [];
  const out = [];
  for (const event of events) {
    if (!event || typeof event.type !== "string") continue;
    const raw = { type: event.type };
    if (typeof event.seq === "number") raw.seq = event.seq;
    if (typeof event.time === "number") raw.time = event.time;
    if (event.data !== void 0 && event.data !== null && typeof event.data === "object") {
      raw.data = event.data;
    }
    out.push(raw);
  }
  return out;
}
async function collectChanges(ctx, sessionId, events) {
  const out = /* @__PURE__ */ new Map();
  const service = ctx.workspaceChanges;
  if (!service) return out;
  for (const event of events) {
    if (event.type !== "workspace/changes") continue;
    const seq = event.seq;
    if (typeof seq !== "number") continue;
    let summary;
    try {
      summary = service.summary(sessionId, seq);
    } catch (error) {
      ctx.logger?.warn("[dsh-share-html] \u8BFB\u53D6\u6587\u4EF6\u6539\u52A8\u6458\u8981\u5931\u8D25\uFF08seq=%s\uFF09\uFF1A%s", seq, String(error));
      continue;
    }
    if (!summary || !Array.isArray(summary.files)) continue;
    const files = summary.files.map((f) => ({
      path: f.path,
      display: f.display,
      added: f.added,
      deleted: f.deleted,
      ...f.binary === true ? { binary: true } : {},
      ...f.oversized === true ? { oversized: true } : {}
    }));
    const diffs = await collectDiffs(ctx, service, sessionId, seq, files.length);
    out.set(seq, {
      kind: "changes",
      files,
      total: summary.total,
      added: summary.added,
      deleted: summary.deleted,
      ...diffs.size ? { diffs } : {}
    });
  }
  return out;
}
var DIFF_CONCURRENCY = 4;
async function collectDiffs(ctx, service, sessionId, seq, count) {
  const out = /* @__PURE__ */ new Map();
  if (count === 0) return out;
  const take = async (index) => {
    const controller = new AbortController();
    try {
      const diff = await service.diff(sessionId, seq, index, controller.signal);
      if (!diff) return;
      const file = { kind: diff.kind };
      if (diff.kind === "text") {
        if (diff.before !== void 0) file.before = diff.before;
        if (diff.after !== void 0) file.after = diff.after;
        if (diff.coarse === true) file.coarse = true;
        file.hunks = (diff.hunks ?? []).map((h) => ({
          oldStart: h.oldStart,
          oldLines: h.oldLines,
          newStart: h.newStart,
          newLines: h.newLines,
          lines: Array.isArray(h.lines) ? h.lines.map((l) => String(l)) : []
        }));
      }
      out.set(index, file);
    } catch (error) {
      ctx.logger?.warn("[dsh-share-html] \u8BFB\u53D6 diff \u5931\u8D25\uFF08seq=%s index=%s\uFF09\uFF1A%s", seq, index, String(error));
    }
  };
  let next = 0;
  const workers = [];
  for (let w = 0; w < Math.min(DIFF_CONCURRENCY, count); w += 1) {
    workers.push((async () => {
      for (; ; ) {
        const index = next;
        next += 1;
        if (index >= count) return;
        await take(index);
      }
    })());
  }
  await Promise.all(workers);
  return out;
}
function collectImageRefs(model) {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  const push = (ref) => {
    if (!ref || seen.has(ref.attachmentId)) return;
    seen.add(ref.attachmentId);
    out.push(ref);
  };
  for (const turn of model.turns) {
    if (turn.user) {
      for (const block of turn.user.blocks) {
        if (block.kind !== "files") continue;
        for (const f of block.files) push(f.image);
      }
    }
    for (const msg of turn.assistants) {
      for (const block of msg.blocks) {
        if (block.kind === "tool") {
          for (const ref of block.resultImages ?? []) push(ref);
        }
        if (block.kind === "images") {
          for (const ref of block.imageRefs ?? []) push(ref);
        }
      }
    }
  }
  return out;
}
function* iterDeliverables(model) {
  for (const turn of model.turns) {
    for (const msg of turn.assistants) {
      for (const block of msg.blocks) {
        if (block.kind === "deliverables") yield block;
      }
    }
  }
}
var DELIVERABLE_IMAGE_RE = /\.(png|jpe?g|webp|gif)$/i;
var DELIVERABLE_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
async function attachDeliverableImages(ctx, blocks) {
  if (!blocks.length) return;
  const service = ctx.attachments;
  for (const block of blocks) {
    for (const file of block.files) {
      if (!DELIVERABLE_IMAGE_RE.test(file.path)) continue;
      try {
        const info = await stat(file.path);
        if (!info.isFile()) {
          file.imageMissing = "\u4E0D\u662F\u6587\u4EF6";
          continue;
        }
        if (info.size > DELIVERABLE_IMAGE_MAX_BYTES) {
          file.imageMissing = "\u6587\u4EF6\u8FC7\u5927\uFF08>8MB\uFF09\uFF0C\u672A\u5185\u5D4C";
          continue;
        }
        const bytes = await readFile(file.path);
        if (service) {
          const meta2 = probeImageSize(bytes);
          if (meta2) {
            const target = {
              width: THUMB_MAX_WIDTH,
              height: Math.max(1, Math.round(THUMB_MAX_WIDTH * (meta2.height / meta2.width))),
              maxBytes: THUMB_MAX_BYTES
            };
            try {
              const thumb = await service.readImageRequest(
                { attachmentId: `file:${file.path}`, mediaType: meta2.mediaType, bytes: bytes.length, width: meta2.width, height: meta2.height },
                target,
                new AbortController().signal
              );
              if (thumb?.data?.length) {
                file.image = {
                  key: file.path,
                  thumb: toDataUri(thumb.data, thumb.mediaType),
                  width: thumb.width,
                  height: thumb.height,
                  thumbBytes: thumb.bytes,
                  ...file.description ? { name: file.description } : {}
                };
                continue;
              }
            } catch {
            }
          }
        }
        const meta = probeImageSize(bytes);
        const mime = meta?.mediaType ?? (() => {
          const ext = DELIVERABLE_IMAGE_RE.exec(file.path)?.[1]?.toLowerCase();
          return ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "webp" ? "image/webp" : ext === "gif" ? "image/gif" : "image/png";
        })();
        file.image = {
          key: file.path,
          thumb: toDataUri(bytes, mime),
          width: meta?.width ?? 0,
          height: meta?.height ?? 0,
          thumbBytes: bytes.length,
          ...file.description ? { name: file.description } : {}
        };
      } catch (error) {
        file.imageMissing = "\u6587\u4EF6\u8BFB\u53D6\u5931\u8D25";
        ctx.logger?.warn("[dsh-share-html] \u8BFB\u53D6\u4EA4\u4ED8\u56FE\u7247\u5931\u8D25\uFF08%s\uFF09\uFF1A%s", file.path, String(error));
      }
    }
  }
}
function probeImageSize(data) {
  if (data.length > 24 && data[0] === 137 && data[1] === 80) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20), mediaType: "image/png" };
  }
  if (data.length > 10 && data[0] === 71 && data[1] === 73 && data[2] === 70) {
    const width = data[6] | data[7] << 8;
    const height = data[8] | data[9] << 8;
    return { width, height, mediaType: "image/gif" };
  }
  if (data.length > 4 && data[0] === 255 && data[1] === 216) {
    let i = 2;
    while (i < data.length - 9) {
      if (data[i] !== 255) {
        i += 1;
        continue;
      }
      const marker = data[i + 1];
      const length = data[i + 2] << 8 | data[i + 3];
      if (marker >= 192 && marker <= 207 && marker !== 196 && marker !== 200 && marker !== 204) {
        const height = data[i + 5] << 8 | data[i + 6];
        const width = data[i + 7] << 8 | data[i + 8];
        return { width, height, mediaType: "image/jpeg" };
      }
      i += 2 + length;
    }
  }
  if (data.length > 30 && data[0] === 82 && data[1] === 73 && data[8] === 87) {
    return { width: 0, height: 0, mediaType: "image/webp" };
  }
  return void 0;
}
var THUMB_MAX_WIDTH = 320;
var THUMB_MAX_BYTES = 48 * 1024;
var FULL_IMAGE_BUDGET = 2 * 1024 * 1024;
async function collectImages(ctx, refs) {
  const service = ctx.attachments;
  if (!service || !refs.length) return [];
  const out = [];
  let fullBudget = FULL_IMAGE_BUDGET;
  for (const ref of refs) {
    const full = { ...ref, bytes: ref.bytes ?? 0, width: ref.width ?? 0, height: ref.height ?? 0 };
    try {
      const longSide = THUMB_MAX_WIDTH;
      const ratio = full.width > 0 && full.height > 0 ? full.height / full.width : 1;
      const thumbTarget = {
        width: longSide,
        height: Math.max(1, Math.round(longSide * ratio)),
        maxBytes: THUMB_MAX_BYTES
      };
      const thumb = await service.readImageRequest(full, thumbTarget, new AbortController().signal);
      if (!thumb?.data?.length) continue;
      const thumbUri = toDataUri(thumb.data, thumb.mediaType);
      const image = {
        key: ref.attachmentId,
        thumb: thumbUri,
        width: thumb.width,
        height: thumb.height,
        thumbBytes: thumb.bytes
      };
      if (ref.name) image.name = ref.name;
      if (fullBudget > 0 && full.bytes > 0 && full.bytes <= fullBudget) {
        try {
          const fullImage = await service.readImageRequest(full, {
            width: full.width || full.bytes,
            height: full.height || full.bytes,
            maxBytes: full.bytes
          }, new AbortController().signal);
          if (fullImage?.data?.length && fullImage.bytes <= fullBudget) {
            image.full = toDataUri(fullImage.data, fullImage.mediaType);
            image.fullBytes = fullImage.bytes;
            fullBudget -= fullImage.bytes;
          }
        } catch {
        }
      }
      out.push(image);
    } catch (error) {
      ctx.logger?.warn("[dsh-share-html] \u8BFB\u53D6\u56FE\u7247\u5931\u8D25\uFF08%s\uFF09\uFF1A%s", ref.attachmentId, String(error));
    }
  }
  return out;
}
function toDataUri(data, mediaType) {
  return `data:${mediaType};base64,${Buffer.from(data).toString("base64")}`;
}
function defaultTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return void 0;
  }
}
function createHandlers(ctx, options = {}) {
  return {
    "share-html/capabilities": (args) => capabilitiesForRequest(args),
    "share-html/turns": (args) => turnSummariesForRequest(ctx, args, options),
    "share-html/render": (args) => renderForRequest(ctx, args, options),
    "share-html/inspect": async (args) => {
      const result = await renderForRequest(ctx, args, options);
      if ("__error" in result) return result;
      return {
        filename: result.filename,
        stats: result.stats,
        warnings: result.warnings,
        redaction: { total: result.redaction.total, mode: result.redaction.mode }
      };
    }
  };
}
export {
  FULL_IMAGE_BUDGET,
  MAX_EVENTS,
  MAX_HTML_BYTES,
  THUMB_MAX_WIDTH,
  attachDeliverableImages,
  capabilitiesForRequest,
  collectChanges,
  collectImageRefs,
  collectImages,
  createHandlers,
  probeImageSize,
  renderForRequest,
  toDataUri,
  toRawEvents,
  turnSummariesForRequest
};

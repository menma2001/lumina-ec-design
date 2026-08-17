import React, { useState, useRef, useEffect, useCallback } from "react";
import {
  buildBuckets,
  allocate,
  applyPicks,
  releasePicks,
  quote,
  isQuoteValid,
  calcTotal,
  simulate,
  GRADE_RATE,
  LOCK_HOLD_MS,
  yen,
} from "./domain.js";

/* ──────────────────────────────────────────────────────────
   Lumina EC ─ 設計検証プロトタイプ
   DOC-007 機能設計書 / DOC-008 テーブル定義書 の実装検証

   目的：設計書に記述した以下が成立することを実際に動かして確かめる
     - 在庫バケット分割による引当（DOC-008 3.5 / DOC-007 3.1）
     - トランザクション境界の分割と補償処理（DOC-007 2.1〜2.4）
     - 与信タイムアウト時の不確定状態（DOC-007 2.5）
     - 冪等キーによる二重送信の吸収（DOC-007 2.6）
     - 下取り査定の有効期限検証（BR-05 / BR-06）
   ────────────────────────────────────────────────────────── */

const C = {
  ink: "#22262A",
  paper: "#FBFAF8",
  line: "#E3E0DA",
  slate: "#3E5C76",
  sand: "#C9B99B",
  panel: "#15181B",
  panelLine: "#2C3237",
  panelText: "#C9D1D6",
  panelMute: "#6E7A82",
  commit: "#12796F",
  compensate: "#A8443C",
  unknown: "#6D5D96",
  hold: "#B07D2B",
};

const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

/* ── マスタ（DOC-000 3章の製品ラインナップより） ───────────── */

const SKUS = [
  {
    skuId: 1041,
    code: "LM-PH-A5P-256-SB",
    product: "Lumina Phone A5 Pro",
    variation: "256GB / スレートブルー",
    price: 124800,
    bucketCount: 32,
    allowCvs: false,
    careEligible: true,
    initialStock: 96,
  },
  {
    skuId: 1012,
    code: "LM-PH-A5-128-GR",
    product: "Lumina Phone A5",
    variation: "128GB / グラファイト",
    price: 79800,
    bucketCount: 8,
    allowCvs: true,
    careEligible: true,
    initialStock: 40,
  },
  {
    skuId: 3021,
    code: "LM-BD-2P-BK",
    product: "Lumina Buds 2 Pro",
    variation: "グラファイト",
    price: 34800,
    bucketCount: 8,
    allowCvs: true,
    careEligible: false,
    initialStock: 12,
  },
];

const TRADEIN_MODELS = [
  { modelId: 3312, name: "Lumina Phone A4", capacity: "128GB", base: 46000 },
  { modelId: 3318, name: "Lumina Phone A3 Pro", capacity: "256GB", base: 38000 },
  { modelId: 3401, name: "他社製スマートフォン", capacity: "128GB", base: 21000 },
];

// tradein_price_rule 相当（グレード係数）
const CONDITION_ITEMS = [
  { code: "EXTERIOR", label: "外装" },
  { code: "SCREEN", label: "画面" },
  { code: "BATTERY", label: "バッテリー" },
  { code: "ACCESSORIES", label: "付属品" },
];

const CARE_PLAN = { planId: 2, name: "Lumina Care 3年", price: 14800 };

/* ── 画面 ───────────────────────────────────────────────── */

export default function LuminaOrderLab() {
  const [tab, setTab] = useState("flow");

  return (
    <div style={{ background: C.paper, color: C.ink }} className="min-h-screen w-full">
      <style>{`
        @media (prefers-reduced-motion: reduce) {
          * { animation: none !important; transition: none !important; }
        }
        .lm-focus:focus-visible { outline: 2px solid ${C.slate}; outline-offset: 2px; }
        @keyframes lmPulse { 0%,100% { opacity: 1 } 50% { opacity: .45 } }
        .lm-live { animation: lmPulse 1.1s ease-in-out infinite; }
      `}</style>

      <header
        className="border-b px-5 py-3 flex flex-wrap items-center gap-x-6 gap-y-3"
        style={{ borderColor: C.line }}
      >
        <div className="flex items-baseline gap-3">
          <span
            className="text-base font-semibold"
            style={{ letterSpacing: "0.22em" }}
          >
            LUMINA
          </span>
          <span className="text-xs" style={{ color: C.panelMute, fontFamily: MONO }}>
            ORDER LAB
          </span>
        </div>
        <p className="text-xs leading-snug" style={{ color: "#6B7076" }}>
          設計書 DOC-007 / DOC-008 の検証用プロトタイプ。左が会員の画面、右が内部処理です。
        </p>
        <nav className="ml-auto flex gap-1">
          {[
            ["flow", "注文確定フロー"],
            ["bench", "同時注文の比較"],
          ].map(([k, label]) => (
            <button
              key={k}
              onClick={() => setTab(k)}
              className="lm-focus px-3 py-1.5 text-xs rounded-sm border transition-colors"
              style={{
                fontFamily: MONO,
                borderColor: tab === k ? C.ink : C.line,
                background: tab === k ? C.ink : "transparent",
                color: tab === k ? C.paper : C.ink,
              }}
            >
              {label}
            </button>
          ))}
        </nav>
      </header>

      {tab === "flow" ? <FlowLab /> : <Bench />}

      <footer
        className="px-5 py-4 text-xs border-t"
        style={{ borderColor: C.line, color: "#8A8F95" }}
      >
        架空企業の設計題材にもとづく検証用プロトタイプです。永続化・認証・決済は行いません。
      </footer>
    </div>
  );
}

/* ══════════════════════════════════════════════════════════
   注文確定フロー
   ══════════════════════════════════════════════════════════ */

const PHASES = [
  { key: "T1", label: "T1 引当・検証", note: "DBトランザクション" },
  { key: "EXT", label: "外部 与信要求", note: "トランザクション外" },
  { key: "T2", label: "T2 確定・保証登録", note: "DBトランザクション" },
];

function FlowLab() {
  const [sku, setSku] = useState(SKUS[0]);
  const [stock, setStock] = useState(() =>
    Object.fromEntries(SKUS.map((s) => [s.skuId, buildBuckets(s.initialStock, s.bucketCount)]))
  );
  const [qty, setQty] = useState(1);
  const [isPlus, setIsPlus] = useState(false);
  const [care, setCare] = useState(false);

  const [appraisal, setAppraisal] = useState(null);
  const [grades, setGrades] = useState({ EXTERIOR: "B", SCREEN: "A", BATTERY: "B", ACCESSORIES: "C" });
  const [modelId, setModelId] = useState(TRADEIN_MODELS[0].modelId);

  const [fault, setFault] = useState("NONE");
  const [log, setLog] = useState([]);
  const [phase, setPhase] = useState(null);
  const [order, setOrder] = useState(null);
  const [lockedBuckets, setLockedBuckets] = useState([]);
  const [busy, setBusy] = useState(false);

  const idemCache = useRef(new Map());
  const timers = useRef([]);
  const seq = useRef(0);

  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const wait = (ms) => new Promise((res) => timers.current.push(setTimeout(res, ms)));

  const push = useCallback((tag, text, code) => {
    seq.current += 1;
    setLog((l) => [
      ...l,
      { id: seq.current, t: new Date(), tag, text, code },
    ]);
  }, []);

  const buckets = stock[sku.skuId];
  const available = buckets.reduce((a, b) => a + b, 0);
  const availability =
    available === 0 ? "OUT_OF_STOCK" : available <= 5 ? "LOW_STOCK" : "IN_STOCK";

  /* ── 下取り仮査定（FR-029 / FR-030） ─────────────────── */
  const runAppraisal = () => {
    const model = TRADEIN_MODELS.find((m) => m.modelId === modelId);
    const q = quote(model.base, grades, { isPlus });
    setAppraisal({
      appraisalId: 7731 + (seq.current % 90),
      model,
      ...q,
      expired: false,
    });
    push("APPR", `仮査定を保存 ${yen(q.provisional + q.bonus)}（有効期限14日）`);
  };

  const expireAppraisal = () => {
    setAppraisal((a) => (a ? { ...a, expired: true } : a));
    push("APPR", "検証のため査定を期限切れ状態にしました");
  };

  /* ── 金額計算（FR-025 / BR-10） ──────────────────────── */
  const subtotal = sku.price * qty;
  const shipping = isPlus ? 0 : subtotal >= 30000 ? 0 : 800;
  const warranty = care && sku.careEligible ? CARE_PLAN.price : 0;
  const tradeinRaw =
    appraisal && !appraisal.expired && isQuoteValid(appraisal)
      ? appraisal.provisional + appraisal.bonus
      : 0;
  const money = calcTotal({ subtotal, shipping, warranty, tradein: tradeinRaw });
  const tradein = money.applied;
  const total = money.total;

  /* ── 注文確定（DOC-007 PR-01） ───────────────────────── */
  const confirmOrder = async (idemKey, isRetry = false) => {
    if (busy) return;
    setBusy(true);
    setLockedBuckets([]);

    // 冪等キーの重複確認（DOC-007 2.6）
    if (idemCache.current.has(idemKey)) {
      const cached = idemCache.current.get(idemKey);
      push("IDEM", `冪等キーが処理済み。既存の注文 ${cached.orderNo} を返却（200）`);
      setOrder(cached);
      setBusy(false);
      return;
    }

    if (isRetry) push("IDEM", `同一の冪等キーで再送 ${idemKey}`);
    push("REQ", `POST /api/v1/orders  Idempotency-Key: ${idemKey}`);

    /* ---- フェーズ T1 ---- */
    setPhase("T1");
    await wait(320);
    push("T1", "トランザクション開始");

    const orderNo = "LM" + new Date().toISOString().slice(0, 10).replace(/-/g, "") + String(10000000 + seq.current * 137).slice(1);
    push("T1", `注文レコードを作成 ${orderNo}（状態=処理中）`);

    const forcedShortage = fault === "STOCK";
    const result = forcedShortage
      ? { ok: false, picks: [], probes: buckets.length, start: 0 }
      : allocate(buckets, qty, `member-40211-${idemKey}`);

    await wait(260);

    if (!result.ok) {
      push("T1", `引当に失敗（${forcedShortage ? "検証のため在庫不足を強制" : "在庫不足"}）`, "ORD-001");
      push("T1", "トランザクションをロールバック");
      setPhase(null);
      setOrder({ orderNo, status: "FAILED", reason: "STOCK_SHORTAGE", http: 409, code: "ORD-001" });
      setBusy(false);
      return;
    }

    setLockedBuckets(result.picks.map((p) => p.bucketNo));
    push(
      "T1",
      `bucket#${result.start} から巡回し ${result.picks.map((p) => `#${p.bucketNo}×${p.qty}`).join(" ")} をロック（探索${result.probes}件）`
    );

    // 査定の有効期限を再検証（BR-05 / FR-033）
    if (appraisal) {
      if (appraisal.expired) {
        push("T1", "下取り査定の有効期限が切れています", "ORD-002");
        push("T1", "トランザクションをロールバック（引当は確定していません）");
        setPhase(null);
        setOrder({ orderNo, status: "FAILED", reason: "APPRAISAL_EXPIRED", http: 409, code: "ORD-002" });
        setBusy(false);
        return;
      }
      push("T1", `査定 #${appraisal.appraisalId} を充当（有効期限内）`);
    }

    // 在庫を確定的に減算（T1コミット）
    setStock((s) => ({ ...s, [sku.skuId]: applyPicks(s[sku.skuId], result.picks) }));
    push("T1", "コミット。ロックを解放");

    /* ---- フェーズ 外部（トランザクション外） ---- */
    setPhase("EXT");
    await wait(200);
    push("EXT", `決済代行へ与信要求 ${yen(total)}（この間ロックは保持しない）`);
    await wait(900);

    const rollbackStock = () => {
      setStock((s) => ({ ...s, [sku.skuId]: releasePicks(s[sku.skuId], result.picks) }));
    };

    if (fault === "AUTH_NG") {
      push("EXT", "与信が否認されました", "PAY-001");
      setPhase("COMP");
      await wait(300);
      push("COMP", "補償処理を開始（DOC-007 2.4）");
      rollbackStock();
      setLockedBuckets([]);
      push("COMP", `引当を解放 ${result.picks.map((p) => `#${p.bucketNo}×${p.qty}`).join(" ")}`);
      if (appraisal) push("COMP", "査定の充当を解除（有効期限は元のまま）");
      push("COMP", "注文の状態を「失敗」へ更新（レコードは残す）");
      setPhase(null);
      setOrder({ orderNo, status: "FAILED", reason: "AUTH_FAILED", http: 409, code: "PAY-001" });
      setBusy(false);
      return;
    }

    if (fault === "TIMEOUT") {
      push("EXT", "与信がタイムアウト。成立したか不明です", "—");
      push("EXT", "決済を状態不明として記録（payment.status = UNKNOWN）");
      setPhase("UNKNOWN");
      setOrder({ orderNo, status: "UNKNOWN", http: 202 });
      push("REQ", "202 Accepted を返却。クライアントは pollingUrl を照会します");

      for (let i = 1; i <= 3; i++) {
        await wait(700);
        push("POLL", `決済結果を照会（${i}/3）`);
      }
      await wait(300);
      push("POLL", "与信の成立を確認。フェーズ3へ進みます");
    }

    /* ---- フェーズ T2 ---- */
    setPhase("T2");
    await wait(260);
    push("T2", "トランザクション開始");
    push("T2", "決済レコードと取引記録を登録（AUTH）");
    if (care && sku.careEligible)
      push("T2", "保証契約を登録（状態=PENDING、シリアルは出荷時に設定）");
    push("T2", "注文の状態を「確定済」へ更新。カートを空にする");
    await wait(220);
    push("T2", "コミット");
    setPhase(null);
    setLockedBuckets([]);

    const confirmed = {
      orderNo,
      status: "CONFIRMED",
      http: 200,
      total,
      breakdown: { subtotal, shipping, warranty, tradein },
    };
    idemCache.current.set(idemKey, confirmed);
    setOrder(confirmed);
    push("NOTIFY", "通知キューへ登録（注文確認メール）");
    setBusy(false);
  };

  const newKey = () => "idem-" + Math.random().toString(36).slice(2, 12);
  const lastKey = useRef(newKey());

  const handleConfirm = () => {
    lastKey.current = newKey();
    confirmOrder(lastKey.current);
  };
  const handleDouble = async () => {
    const k = newKey();
    lastKey.current = k;
    await confirmOrder(k);
    confirmOrder(k, true);
  };

  const reset = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    setStock(Object.fromEntries(SKUS.map((s) => [s.skuId, buildBuckets(s.initialStock, s.bucketCount)])));
    setOrder(null);
    setLog([]);
    setPhase(null);
    setLockedBuckets([]);
    setAppraisal(null);
    setBusy(false);
    idemCache.current = new Map();
  };

  return (
    <div className="grid lg:grid-cols-2">
      {/* ─── 会員が見る画面 ─── */}
      <section className="p-5 lg:p-7 border-b lg:border-b-0 lg:border-r" style={{ borderColor: C.line }}>
        <Eyebrow>会員が見る画面</Eyebrow>

        <div className="mt-4 border rounded-sm" style={{ borderColor: C.line, background: "#fff" }}>
          <div className="p-4">
            <div className="flex flex-wrap gap-1.5">
              {SKUS.map((s) => (
                <button
                  key={s.skuId}
                  onClick={() => { setSku(s); setCare(false); }}
                  className="lm-focus text-xs px-2.5 py-1 rounded-sm border transition-colors"
                  style={{
                    borderColor: sku.skuId === s.skuId ? C.slate : C.line,
                    color: sku.skuId === s.skuId ? C.slate : "#767B80",
                    background: sku.skuId === s.skuId ? "#EEF2F6" : "transparent",
                  }}
                >
                  {s.product}
                </button>
              ))}
            </div>

            <h2 className="mt-4 text-xl font-semibold tracking-tight">{sku.product}</h2>
            <p className="text-sm mt-0.5" style={{ color: "#6B7076" }}>{sku.variation}</p>
            <p className="mt-3 text-2xl" style={{ fontFamily: MONO }}>{yen(sku.price)}</p>

            <div className="mt-3 flex items-center gap-2 text-sm">
              <Dot
                color={
                  availability === "IN_STOCK" ? C.commit : availability === "LOW_STOCK" ? C.hold : "#9AA0A6"
                }
              />
              <span>
                {availability === "IN_STOCK" ? "在庫あり" : availability === "LOW_STOCK" ? "残りわずか" : "在庫なし"}
              </span>
              <span className="text-xs" style={{ color: "#9AA0A6" }}>
                （APIは数量を返しません — DOC-009 4.3）
              </span>
            </div>

            <div className="mt-4 flex items-center gap-3">
              <label className="text-sm">数量</label>
              <select
                value={qty}
                onChange={(e) => setQty(Number(e.target.value))}
                className="lm-focus border rounded-sm px-2 py-1 text-sm"
                style={{ borderColor: C.line, background: "#fff" }}
              >
                {[1, 2, 3, 5, 8].map((n) => (
                  <option key={n} value={n}>{n}</option>
                ))}
              </select>
              <label className="ml-auto flex items-center gap-2 text-sm">
                <input type="checkbox" className="lm-focus" checked={isPlus} onChange={(e) => setIsPlus(e.target.checked)} />
                Lumina Plus 会員
              </label>
            </div>

            {sku.careEligible && (
              <label className="mt-3 flex items-start gap-2 text-sm">
                <input type="checkbox" className="lm-focus mt-0.5" checked={care} onChange={(e) => setCare(e.target.checked)} />
                <span>
                  {CARE_PLAN.name} を付帯する（{yen(CARE_PLAN.price)}）
                  <span className="block text-xs" style={{ color: "#9AA0A6" }}>
                    購入時のみ加入できます — BR-04
                  </span>
                </span>
              </label>
            )}
          </div>

          {/* 下取り */}
          <div className="border-t p-4" style={{ borderColor: C.line, background: "#FCFAF6" }}>
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">下取り</h3>
              {appraisal && (
                <span
                  className="text-xs px-1.5 py-0.5 rounded-sm"
                  style={{
                    fontFamily: MONO,
                    background: appraisal.expired ? "#F5E7E5" : "#E6F0EE",
                    color: appraisal.expired ? C.compensate : C.commit,
                  }}
                >
                  {appraisal.expired ? "期限切れ" : "仮査定済"}
                </span>
              )}
            </div>

            {!appraisal ? (
              <div className="mt-3 space-y-2">
                <select
                  value={modelId}
                  onChange={(e) => setModelId(Number(e.target.value))}
                  className="lm-focus w-full border rounded-sm px-2 py-1.5 text-sm"
                  style={{ borderColor: C.line, background: "#fff" }}
                >
                  {TRADEIN_MODELS.map((m) => (
                    <option key={m.modelId} value={m.modelId}>{m.name} {m.capacity}</option>
                  ))}
                </select>
                <div className="grid grid-cols-2 gap-2">
                  {CONDITION_ITEMS.map((it) => (
                    <div key={it.code}>
                      <label className="text-xs" style={{ color: "#6B7076" }}>{it.label}</label>
                      <select
                        value={grades[it.code]}
                        onChange={(e) => setGrades({ ...grades, [it.code]: e.target.value })}
                        className="lm-focus w-full border rounded-sm px-2 py-1 text-sm"
                        style={{ borderColor: C.line, background: "#fff" }}
                      >
                        {["A", "B", "C", "D"].map((g) => <option key={g} value={g}>{g}</option>)}
                      </select>
                    </div>
                  ))}
                </div>
                <button
                  onClick={runAppraisal}
                  className="lm-focus w-full text-sm py-2 rounded-sm border transition-colors"
                  style={{ borderColor: C.sand, background: "#F3ECE0" }}
                >
                  査定額を確認する
                </button>
              </div>
            ) : (
              <div className="mt-3 text-sm">
                <p>{appraisal.model.name} {appraisal.model.capacity}</p>
                <p className="mt-1" style={{ fontFamily: MONO }}>
                  {yen(appraisal.provisional)}
                  {appraisal.bonus > 0 && (
                    <span style={{ color: C.slate }}> ＋ Plus上乗せ {yen(appraisal.bonus)}</span>
                  )}
                </p>
                <p className="text-xs mt-1" style={{ color: "#8A8F95" }}>
                  お届け後14日以内にご返送ください。期限を過ぎた場合、充当額を全額ご請求します。
                </p>
                <div className="mt-2 flex gap-2">
                  <button onClick={() => setAppraisal(null)} className="lm-focus text-xs underline">
                    査定をやり直す
                  </button>
                  {!appraisal.expired && (
                    <button onClick={expireAppraisal} className="lm-focus text-xs underline" style={{ color: C.compensate }}>
                      期限切れにして検証する
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 金額 */}
          <div className="border-t p-4" style={{ borderColor: C.line }}>
            <Row label="商品小計" value={yen(subtotal)} />
            <Row label="送料" value={shipping === 0 ? "¥0" : yen(shipping)} note={isPlus ? "Plus会員" : undefined} />
            {warranty > 0 && <Row label="延長保証" value={yen(warranty)} />}
            {tradein > 0 && <Row label="下取り充当" value={"−" + yen(tradein)} accent={C.slate} />}
            {money.capped && (
              <p className="text-xs mt-1" style={{ color: C.hold }}>
                充当額は購入金額を上限とします — BR-10
              </p>
            )}
            <div className="mt-2 pt-2 border-t flex items-baseline justify-between" style={{ borderColor: C.line }}>
              <span className="text-sm">お支払い額</span>
              <span className="text-xl" style={{ fontFamily: MONO }}>{yen(total)}</span>
            </div>

            <button
              onClick={handleConfirm}
              disabled={busy || available === 0}
              className="lm-focus mt-4 w-full py-2.5 text-sm rounded-sm transition-opacity"
              style={{
                background: C.ink,
                color: C.paper,
                opacity: busy || available === 0 ? 0.4 : 1,
              }}
            >
              {busy ? "処理中…" : "注文を確定する"}
            </button>
            <button
              onClick={handleDouble}
              disabled={busy}
              className="lm-focus mt-2 w-full py-2 text-xs rounded-sm border"
              style={{ borderColor: C.line, opacity: busy ? 0.4 : 1 }}
            >
              同じ冪等キーで二重送信する
            </button>
          </div>
        </div>

        {order && <OrderResult order={order} />}
      </section>

      {/* ─── 内部処理 ─── */}
      <section className="p-5 lg:p-7" style={{ background: C.panel, color: C.panelText }}>
        <Eyebrow dark>内部処理</Eyebrow>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <label className="text-xs" style={{ color: C.panelMute, fontFamily: MONO }}>故障注入</label>
          <select
            value={fault}
            onChange={(e) => setFault(e.target.value)}
            className="lm-focus text-xs px-2 py-1 rounded-sm border"
            style={{ borderColor: C.panelLine, background: "#1E2226", color: C.panelText, fontFamily: MONO }}
          >
            <option value="NONE">正常</option>
            <option value="AUTH_NG">与信が否認される</option>
            <option value="TIMEOUT">与信がタイムアウトする</option>
            <option value="STOCK">在庫が不足する</option>
          </select>
          <button
            onClick={reset}
            className="lm-focus ml-auto text-xs px-2.5 py-1 rounded-sm border"
            style={{ borderColor: C.panelLine, color: C.panelMute, fontFamily: MONO }}
          >
            初期化
          </button>
        </div>

        <PhaseBar phase={phase} />

        <BucketView
          buckets={buckets}
          locked={lockedBuckets}
          sku={sku}
        />

        <LogView log={log} />
      </section>
    </div>
  );
}

/* ── 部品 ──────────────────────────────────────────────── */

function Eyebrow({ children, dark }) {
  return (
    <p
      className="text-xs uppercase"
      style={{ fontFamily: MONO, letterSpacing: "0.18em", color: dark ? C.panelMute : "#9AA0A6" }}
    >
      {children}
    </p>
  );
}

function Dot({ color }) {
  return <span className="inline-block w-2 h-2 rounded-full" style={{ background: color }} />;
}

function Row({ label, value, note, accent }) {
  return (
    <div className="flex items-baseline justify-between text-sm py-0.5">
      <span style={{ color: "#6B7076" }}>
        {label}
        {note && <span className="ml-1 text-xs" style={{ color: C.slate }}>{note}</span>}
      </span>
      <span style={{ fontFamily: MONO, color: accent || C.ink }}>{value}</span>
    </div>
  );
}

function PhaseBar({ phase }) {
  const active = (k) => phase === k;
  const done = (k) => {
    const order = ["T1", "EXT", "T2"];
    if (!phase) return false;
    if (phase === "COMP" || phase === "UNKNOWN") return order.indexOf(k) <= 1;
    return order.indexOf(k) < order.indexOf(phase);
  };

  return (
    <div className="mt-5">
      <div className="flex items-stretch gap-1">
        {PHASES.map((p) => {
          const on = active(p.key);
          const fin = done(p.key);
          return (
            <div
              key={p.key}
              className={"flex-1 border rounded-sm px-2.5 py-2 " + (on ? "lm-live" : "")}
              style={{
                borderColor: on ? C.commit : fin ? C.panelLine : C.panelLine,
                background: on ? "#0F2E2B" : fin ? "#1B2124" : "transparent",
              }}
            >
              <p className="text-xs" style={{ fontFamily: MONO, color: on ? "#5FD3C4" : fin ? C.panelText : C.panelMute }}>
                {p.label}
              </p>
              <p className="text-xs mt-0.5" style={{ color: C.panelMute }}>{p.note}</p>
            </div>
          );
        })}
      </div>
      {(phase === "COMP" || phase === "UNKNOWN") && (
        <div
          className="mt-1 border rounded-sm px-2.5 py-2 text-xs lm-live"
          style={{
            fontFamily: MONO,
            borderColor: phase === "COMP" ? C.compensate : C.unknown,
            background: phase === "COMP" ? "#2A1614" : "#1D1830",
            color: phase === "COMP" ? "#E39B93" : "#B3A4DD",
          }}
        >
          {phase === "COMP" ? "補償処理を実行中 — T1の更新を打ち消しています" : "決済が不確定。照会で解消を試みています"}
        </div>
      )}
    </div>
  );
}

function BucketView({ buckets, locked, sku }) {
  const max = Math.max(...buckets, 1);
  const total = buckets.reduce((a, b) => a + b, 0);
  return (
    <div className="mt-6">
      <div className="flex items-baseline justify-between">
        <p className="text-xs" style={{ fontFamily: MONO, color: C.panelMute }}>
          inventory_bucket / sku {sku.skuId}
        </p>
        <p className="text-xs" style={{ fontFamily: MONO }}>
          分割数 {buckets.length} ・ 在庫 {total}
        </p>
      </div>

      <div className="mt-2 flex items-end gap-px" style={{ height: 72 }}>
        {buckets.map((v, i) => {
          const isLocked = locked.includes(i);
          return (
            <div key={i} className="flex-1 flex flex-col justify-end" style={{ minWidth: 3 }}>
              <div
                className={isLocked ? "lm-live" : ""}
                style={{
                  height: `${Math.max((v / max) * 100, 3)}%`,
                  background: isLocked ? C.hold : v === 0 ? "#33393E" : "#3F6F86",
                  transition: "height .28s ease, background .2s ease",
                }}
                title={`bucket#${i}: ${v}`}
              />
            </div>
          );
        })}
      </div>
      <p className="mt-2 text-xs" style={{ color: C.panelMute }}>
        {locked.length > 0
          ? `ロック中 bucket#${locked.join(", #")} — 他のバケットは同時に引当できます`
          : "会員IDのハッシュで開始位置を決め、巡回して確保します（DOC-007 3.1）"}
      </p>
    </div>
  );
}

const TAG_STYLE = {
  T1: { c: "#5FD3C4", bg: "#0F2E2B" },
  T2: { c: "#5FD3C4", bg: "#0F2E2B" },
  EXT: { c: "#8FB3C7", bg: "#16242C" },
  COMP: { c: "#E39B93", bg: "#2A1614" },
  POLL: { c: "#B3A4DD", bg: "#1D1830" },
  IDEM: { c: "#D8C08C", bg: "#2A2416" },
  REQ: { c: "#C9D1D6", bg: "#22282C" },
  APPR: { c: "#D8C08C", bg: "#2A2416" },
  NOTIFY: { c: "#8A939A", bg: "#1E2225" },
};

function LogView({ log }) {
  const ref = useRef(null);
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [log]);

  return (
    <div className="mt-6">
      <p className="text-xs" style={{ fontFamily: MONO, color: C.panelMute }}>
        アプリケーションログ
      </p>
      <div
        ref={ref}
        className="mt-2 border rounded-sm p-3 overflow-y-auto"
        style={{ borderColor: C.panelLine, height: 300, background: "#101315" }}
      >
        {log.length === 0 ? (
          <p className="text-xs" style={{ color: C.panelMute, fontFamily: MONO }}>
            操作するとここに処理が流れます。
          </p>
        ) : (
          log.map((e) => {
            const st = TAG_STYLE[e.tag] || TAG_STYLE.NOTIFY;
            return (
              <div key={e.id} className="flex gap-2 text-xs py-0.5" style={{ fontFamily: MONO }}>
                <span style={{ color: C.panelMute }}>
                  {e.t.toLocaleTimeString("ja-JP", { hour12: false })}.
                  {String(e.t.getMilliseconds()).padStart(3, "0")}
                </span>
                <span
                  className="px-1 rounded-sm shrink-0"
                  style={{ color: st.c, background: st.bg, minWidth: 46, textAlign: "center" }}
                >
                  {e.tag}
                </span>
                <span className="flex-1" style={{ color: C.panelText }}>
                  {e.text}
                  {e.code && e.code !== "—" && (
                    <span style={{ color: C.compensate }}> [{e.code}]</span>
                  )}
                </span>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

function OrderResult({ order }) {
  const ok = order.status === "CONFIRMED";
  const unknown = order.status === "UNKNOWN";
  const color = ok ? C.commit : unknown ? C.unknown : C.compensate;
  const messages = {
    STOCK_SHORTAGE: "ご指定の数量をご用意できませんでした。数量を変更してお試しください。",
    APPRAISAL_EXPIRED: "下取り査定の有効期限が切れました。再査定のうえお進みください。",
    AUTH_FAILED: "お支払いが承認されませんでした。別のお支払い方法をお試しください。",
  };

  return (
    <div className="mt-5 border rounded-sm p-4" style={{ borderColor: color, background: ok ? "#F1F7F5" : unknown ? "#F3F1F8" : "#FBF2F1" }}>
      <div className="flex items-center gap-2">
        <Dot color={color} />
        <p className="text-sm font-semibold" style={{ color }}>
          {ok ? "ご注文を承りました" : unknown ? "処理中です" : "注文が成立しませんでした"}
        </p>
        <span className="ml-auto text-xs" style={{ fontFamily: MONO, color: "#8A8F95" }}>
          HTTP {order.http}
        </span>
      </div>
      <p className="mt-2 text-xs" style={{ fontFamily: MONO, color: "#6B7076" }}>{order.orderNo}</p>
      {ok ? (
        <p className="mt-2 text-sm">
          お支払い額 <span style={{ fontFamily: MONO }}>{yen(order.total)}</span>
        </p>
      ) : (
        <p className="mt-2 text-sm">{messages[order.reason] || "しばらくお待ちください。"}</p>
      )}
      {!ok && !unknown && (
        <p className="mt-2 text-xs" style={{ color: "#8A8F95" }}>
          カートの内容は保持しています — DOC-013 10.4
        </p>
      )}
    </div>
  );
}

/* ══════════════════════════════════════════════════════════
   同時注文の比較（DOC-004 4.3 の主張を検証）
   ══════════════════════════════════════════════════════════ */

function Bench() {
  const [orders, setOrders] = useState(600);
  const [stock, setStock] = useState(800);

  const cases = [1, 8, 32].map((b) => simulate(b, orders, stock));
  const worst = Math.max(...cases.map((c) => c.worstWaitMs), 1);

  return (
    <div className="p-5 lg:p-7">
      <Eyebrow>同時注文の比較</Eyebrow>
      <h2 className="mt-2 text-lg font-semibold tracking-tight">
        在庫を分割すると、ロックの待ち行列はどう変わるか
      </h2>
      <p className="mt-2 text-sm max-w-2xl" style={{ color: "#6B7076" }}>
        DOC-004 4.3で分割管理を選んだ根拠を、同じ引当アルゴリズムで確かめます。
        同一SKUに注文が集中したとき、1件あたりのロック保持を {LOCK_HOLD_MS}ms として、
        最も混んだバケットの待ち時間を出しています。
      </p>

      <div className="mt-5 flex flex-wrap gap-5">
        <Slider label="瞬間的に集中した注文数" value={orders} min={100} max={2000} step={100} onChange={setOrders} />
        <Slider label="在庫数" value={stock} min={200} max={2000} step={100} onChange={setStock} />
      </div>

      <div className="mt-6 grid md:grid-cols-3 gap-4">
        {cases.map((c) => (
          <div key={c.bucketCount} className="border rounded-sm p-4" style={{ borderColor: C.line, background: "#fff" }}>
            <div className="flex items-baseline justify-between">
              <p className="text-sm font-semibold">分割数 {c.bucketCount}</p>
              {c.bucketCount === 32 && (
                <span className="text-xs px-1.5 py-0.5 rounded-sm" style={{ background: "#E6F0EE", color: C.commit, fontFamily: MONO }}>
                  発売直後の主力SKU
                </span>
              )}
              {c.bucketCount === 1 && (
                <span className="text-xs px-1.5 py-0.5 rounded-sm" style={{ background: "#F5E7E5", color: C.compensate, fontFamily: MONO }}>
                  分割しない場合
                </span>
              )}
            </div>

            <p className="mt-3 text-3xl" style={{ fontFamily: MONO }}>
              {(c.worstWaitMs / 1000).toFixed(2)}
              <span className="text-sm ml-1" style={{ color: "#8A8F95" }}>秒</span>
            </p>
            <p className="text-xs" style={{ color: "#8A8F95" }}>最も混んだバケットの待ち時間</p>

            <div className="mt-3 h-2 rounded-sm overflow-hidden" style={{ background: "#EFEDE9" }}>
              <div
                style={{
                  width: `${(c.worstWaitMs / worst) * 100}%`,
                  height: "100%",
                  background: c.worstWaitMs > 3000 ? C.compensate : c.worstWaitMs > 1000 ? C.hold : C.commit,
                  transition: "width .3s ease",
                }}
              />
            </div>

            <dl className="mt-3 text-xs space-y-1">
              <div className="flex justify-between">
                <dt style={{ color: "#8A8F95" }}>最大待ち件数</dt>
                <dd style={{ fontFamily: MONO }}>{c.maxQueue} 件</dd>
              </div>
              <div className="flex justify-between">
                <dt style={{ color: "#8A8F95" }}>引当できず</dt>
                <dd style={{ fontFamily: MONO }}>{c.failed} 件</dd>
              </div>
              <div className="flex justify-between">
                <dt style={{ color: "#8A8F95" }}>NFR-P-09（3秒以内）</dt>
                <dd style={{ fontFamily: MONO, color: c.worstWaitMs <= 3000 ? C.commit : C.compensate }}>
                  {c.worstWaitMs <= 3000 ? "満たす" : "満たさない"}
                </dd>
              </div>
            </dl>

            <div className="mt-3 flex items-end gap-px" style={{ height: 40 }}>
              {c.hits.slice(0, 32).map((h, i) => (
                <div key={i} className="flex-1 flex flex-col justify-end" style={{ minWidth: 2 }}>
                  <div
                    style={{
                      height: `${Math.max((h / Math.max(...c.hits, 1)) * 100, 4)}%`,
                      background: "#3F6F86",
                    }}
                  />
                </div>
              ))}
            </div>
            <p className="mt-1 text-xs" style={{ color: "#9AA0A6" }}>バケットごとの引当件数</p>
          </div>
        ))}
      </div>

      <div className="mt-6 border-l-2 pl-4 max-w-2xl" style={{ borderColor: C.sand }}>
        <p className="text-sm">
          分割しない場合、同一の在庫行に全注文が直列で並びます。分割数を増やすと待ちが分散し、
          NFR-P-09 の「待ち時間3秒以内」を満たせるようになります。
        </p>
        <p className="mt-2 text-xs" style={{ color: "#8A8F95" }}>
          このモデルは待ち行列の深さのみを扱う単純化したものです。実機ではロック取得のオーバーヘッド、
          コネクションプールの上限（DOC-011 5.3）、レプリケーション遅延が加わります。数値そのものではなく、
          分割数による傾向を確認する目的で作っています。
        </p>
      </div>
    </div>
  );
}

function Slider({ label, value, min, max, step, onChange }) {
  return (
    <label className="text-sm">
      <span style={{ color: "#6B7076" }}>{label}</span>
      <span className="ml-2" style={{ fontFamily: MONO }}>{value}</span>
      <input
        type="range"
        className="lm-focus block mt-1 w-56"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

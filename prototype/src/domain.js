/**
 * Lumina EC ドメインロジック
 *
 * 画面から独立した純粋関数として実装する。UIを介さずテストできるようにするため。
 * 対応文書：DOC-007 機能設計書 3章 / DOC-008 テーブル定義書 3.4〜3.6
 */

/** 在庫を分割数に応じてバケットへ均等配分する（DOC-008 3.4） */
export function buildBuckets(total, bucketCount) {
  if (total < 0) throw new RangeError("total must be >= 0");
  if (bucketCount < 1) throw new RangeError("bucketCount must be >= 1");
  // 在庫数が分割数を下回る場合は実在庫数と同数にする（DOC-008 3.5）
  const n = Math.min(bucketCount, Math.max(total, 1));
  const buckets = Array.from({ length: n }, () => 0);
  for (let i = 0; i < total; i++) buckets[i % n] += 1;
  return buckets;
}

/** 会員IDから開始バケットを決めるためのハッシュ */
export function hashToInt(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/**
 * 在庫引当（DOC-007 3.1）
 *
 * 1. 開始バケット番号を hash(memberKey) mod bucketCount で決定する
 * 2. 開始番号から巡回し、引当可能数のあるバケットから確保する
 * 3. 単一バケットで不足する場合は複数バケットから按分する
 * 4. 全バケットを巡回しても不足する場合は失敗とする
 *
 * 返却する picks は bucket_no 昇順にソートする。呼び出し側はこの順序で
 * ロックを取得することでデッドロックを回避する（DOC-007 3.2）。
 *
 * 本関数は buckets を変更しない。確保の確定は呼び出し側が行う。
 */
export function allocate(buckets, qty, memberKey) {
  if (qty < 1) throw new RangeError("qty must be >= 1");
  const n = buckets.length;
  const start = hashToInt(memberKey) % n;
  const picks = [];
  let remain = qty;
  let probes = 0;

  for (let i = 0; i < n && remain > 0; i++) {
    const idx = (start + i) % n;
    probes++;
    if (buckets[idx] > 0) {
      const take = Math.min(buckets[idx], remain);
      picks.push({ bucketNo: idx, qty: take });
      remain -= take;
    }
  }

  if (remain > 0) return { ok: false, picks: [], probes, start };

  picks.sort((a, b) => a.bucketNo - b.bucketNo);
  return { ok: true, picks, probes, start };
}

/** picks を在庫へ反映する（引当確定） */
export function applyPicks(buckets, picks) {
  const next = [...buckets];
  for (const p of picks) {
    if (next[p.bucketNo] < p.qty) throw new Error("bucket underflow");
    next[p.bucketNo] -= p.qty;
  }
  return next;
}

/** picks を戻す（補償処理 — DOC-007 2.4） */
export function releasePicks(buckets, picks) {
  const next = [...buckets];
  for (const p of picks) next[p.bucketNo] += p.qty;
  return next;
}

/* ── 下取り査定（DOC-007 4章 / BR-06, BR-09） ─────────────── */

export const GRADE_RATE = { A: 1.0, B: 0.82, C: 0.6, D: 0.35 };
export const QUOTE_VALID_DAYS = 14;

/**
 * 仮査定額を算出する。
 * Plus会員は10%を上乗せする（BR-09）。上乗せ額は査定時点のスナップショットとして
 * 別に返し、会員ランクが後に変わっても影響しないようにする（DOC-005 5.1）。
 */
export function quote(basePrice, grades, { isPlus = false, now = Date.now() } = {}) {
  const values = Object.values(grades);
  if (values.length === 0) throw new RangeError("grades must not be empty");
  const rate = values.reduce((acc, g) => {
    const r = GRADE_RATE[g];
    if (r === undefined) throw new RangeError(`unknown grade: ${g}`);
    return acc + r;
  }, 0) / values.length;

  const provisional = Math.round((basePrice * rate) / 100) * 100;
  const bonus = isPlus ? Math.round((provisional * 0.1) / 100) * 100 : 0;

  return {
    provisional,
    bonus,
    quotedAt: now,
    expiresAt: now + QUOTE_VALID_DAYS * 86400000,
  };
}

/** 査定が有効期限内か（BR-05 / FR-033） */
export function isQuoteValid(appraisal, now = Date.now()) {
  return now < appraisal.expiresAt;
}

/* ── 金額計算（FR-025 / BR-10） ──────────────────────────── */

/** 下取り充当額は購入金額を上限とする（BR-10） */
export function calcTotal({ subtotal, shipping = 0, warranty = 0, tradein = 0 }) {
  const chargeable = subtotal + shipping + warranty;
  const applied = Math.min(tradein, chargeable);
  return { chargeable, applied, total: chargeable - applied, capped: tradein > applied };
}

/* ── 待ち行列モデル（DOC-004 4.3 の検証） ───────────────── */

export const LOCK_HOLD_MS = 8;

/**
 * 同一SKUへ注文が集中したときの、バケットごとの引当件数を求める。
 * 最も件数が多いバケットが直列待ちの最大深さになる。
 * ロック取得のオーバーヘッドや外部通信は含まない単純化したモデルである。
 */
export function simulate(bucketCount, orders, stock) {
  let buckets = buildBuckets(stock, bucketCount);
  const hits = Array.from({ length: buckets.length }, () => 0);
  let failed = 0;

  for (let i = 0; i < orders; i++) {
    const r = allocate(buckets, 1, `member-${i}`);
    if (!r.ok) { failed++; continue; }
    buckets = applyPicks(buckets, r.picks);
    r.picks.forEach((p) => { hits[p.bucketNo] += 1; });
  }

  const maxQueue = hits.length ? Math.max(...hits) : 0;
  return {
    bucketCount: buckets.length,
    hits,
    maxQueue,
    worstWaitMs: maxQueue * LOCK_HOLD_MS,
    failed,
  };
}

export const yen = (n) => "¥" + Math.round(n).toLocaleString("ja-JP");

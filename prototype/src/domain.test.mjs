/**
 * ドメインロジックの検証
 * 実行： node --test src/
 *
 * 設計文書に記述した業務ルールが、実装として成立することを確認する。
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildBuckets, allocate, applyPicks, releasePicks,
  quote, isQuoteValid, calcTotal, simulate, QUOTE_VALID_DAYS,
} from "./domain.js";

/* ── 在庫バケット（DOC-008 3.4 / 3.5） ─────────────────── */

test("在庫は分割数に応じて均等配分される", () => {
  const b = buildBuckets(96, 32);
  assert.equal(b.length, 32);
  assert.equal(b.reduce((a, c) => a + c, 0), 96);
  assert.ok(Math.max(...b) - Math.min(...b) <= 1, "偏りは1以内");
});

test("在庫数が分割数を下回る場合、バケット数は実在庫数と同じになる", () => {
  // 空バケットを走査する無駄を避けるため（DOC-008 3.5）
  assert.equal(buildBuckets(5, 32).length, 5);
});

/* ── 引当（DOC-007 3.1 / 3.2） ──────────────────────────── */

test("引当は在庫を変更しない（確定は呼び出し側の責務）", () => {
  const before = buildBuckets(40, 8);
  const snapshot = [...before];
  allocate(before, 1, "member-1");
  assert.deepEqual(before, snapshot);
});

test("開始バケットは会員IDのハッシュで決まり、会員ごとに分散する", () => {
  const buckets = buildBuckets(320, 32);
  const starts = new Set(
    Array.from({ length: 200 }, (_, i) => allocate(buckets, 1, `member-${i}`).start)
  );
  assert.ok(starts.size > 8, `開始位置が分散していない（${starts.size}種）`);
});

test("単一バケットで不足する場合、複数バケットから按分する", () => {
  const buckets = buildBuckets(16, 8); // 各2個
  const r = allocate(buckets, 5, "member-x");
  assert.equal(r.ok, true);
  assert.ok(r.picks.length >= 3, "複数バケットにまたがる");
  assert.equal(r.picks.reduce((a, p) => a + p.qty, 0), 5);
});

test("picks は bucket_no 昇順である（デッドロック回避 — DOC-007 3.2）", () => {
  const buckets = buildBuckets(16, 8);
  const r = allocate(buckets, 7, "member-y");
  const nos = r.picks.map((p) => p.bucketNo);
  assert.deepEqual(nos, [...nos].sort((a, b) => a - b));
});

test("総在庫を超える引当は失敗する", () => {
  const buckets = buildBuckets(3, 8);
  const r = allocate(buckets, 4, "member-z");
  assert.equal(r.ok, false);
  assert.deepEqual(r.picks, []);
});

test("在庫を超えて引き当てられることはない（総当たり）", () => {
  let buckets = buildBuckets(50, 8);
  let allocated = 0;
  for (let i = 0; i < 200; i++) {
    const r = allocate(buckets, 1, `member-${i}`);
    if (!r.ok) continue;
    buckets = applyPicks(buckets, r.picks);
    allocated++;
  }
  assert.equal(allocated, 50);
  assert.equal(buckets.reduce((a, c) => a + c, 0), 0);
});

/* ── 補償処理（DOC-007 2.4） ────────────────────────────── */

test("補償処理で在庫は引当前の状態に戻る", () => {
  const before = buildBuckets(40, 8);
  const r = allocate(before, 3, "member-comp");
  const after = applyPicks(before, r.picks);
  assert.notDeepEqual(after, before);
  assert.deepEqual(releasePicks(after, r.picks), before);
});

/* ── 下取り査定（BR-06 / BR-09 / DOC-005 5.1） ──────────── */

test("仮査定額はグレードの平均係数で算出される", () => {
  const q = quote(46000, { EXTERIOR: "A", SCREEN: "A", BATTERY: "A", ACCESSORIES: "A" });
  assert.equal(q.provisional, 46000);
  assert.equal(q.bonus, 0);
});

test("Plus会員は10%が上乗せされ、上乗せ額は別に保持される", () => {
  const grades = { EXTERIOR: "A", SCREEN: "A", BATTERY: "A", ACCESSORIES: "A" };
  const q = quote(46000, grades, { isPlus: true });
  assert.equal(q.provisional, 46000, "本体額は上乗せを含まない");
  assert.equal(q.bonus, 4600);
});

test("有効期限は査定から14日である（BR-06）", () => {
  const now = Date.UTC(2026, 7, 16);
  const q = quote(46000, { A: "A" }, { now });
  assert.equal(q.expiresAt - q.quotedAt, QUOTE_VALID_DAYS * 86400000);
  assert.equal(isQuoteValid(q, now + 13 * 86400000), true);
  assert.equal(isQuoteValid(q, now + 15 * 86400000), false, "期限切れは注文不可（BR-05）");
});

test("未定義のグレードは拒否される", () => {
  assert.throws(() => quote(46000, { EXTERIOR: "S" }), RangeError);
});

/* ── 金額計算（BR-10） ──────────────────────────────────── */

test("下取り充当額は購入金額を上限とする", () => {
  const r = calcTotal({ subtotal: 34800, shipping: 0, warranty: 0, tradein: 41800 });
  assert.equal(r.applied, 34800);
  assert.equal(r.total, 0, "支払額が負数にならない");
  assert.equal(r.capped, true);
});

test("充当額が購入金額を下回る場合はそのまま適用される", () => {
  const r = calcTotal({ subtotal: 124800, warranty: 14800, tradein: 41800 });
  assert.equal(r.total, 97800);
  assert.equal(r.capped, false);
});

/* ── 分割管理の効果（DOC-004 4.3 / NFR-P-09） ───────────── */

test("分割数を増やすと待ち行列の最大深さが減る", () => {
  const a = simulate(1, 600, 800);
  const b = simulate(8, 600, 800);
  const c = simulate(32, 600, 800);
  assert.ok(a.maxQueue > b.maxQueue, "1 < 8");
  assert.ok(b.maxQueue > c.maxQueue, "8 < 32");
});

test("分割しない場合、NFR-P-09（待ち3秒以内）を満たさない", () => {
  // 発売直後の瞬間集中を600件とした場合
  const a = simulate(1, 600, 800);
  assert.ok(a.worstWaitMs > 3000, `分割なしの待ち時間 ${a.worstWaitMs}ms`);
});

test("32分割ならNFR-P-09を満たす", () => {
  const c = simulate(32, 600, 800);
  assert.ok(c.worstWaitMs <= 3000, `32分割の待ち時間 ${c.worstWaitMs}ms`);
});

test("在庫が足りていれば引当漏れは発生しない", () => {
  const c = simulate(32, 600, 800);
  assert.equal(c.failed, 0);
});

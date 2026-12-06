// node src/controllers/weightController.test.js
const assert = require('node:assert');
const { toSaoPauloDate, parseBody, withDiffs } = require('./weightController');

const day = (iso) => toSaoPauloDate(new Date(iso)).toISOString();

// 23:30 em SP ainda é o dia anterior, mesmo já sendo o dia seguinte em UTC
assert.strictEqual(day('2026-12-05T02:30:00Z'), '2026-12-04T00:00:00.000Z');
// Meia-noite exata em SP vira o novo dia
assert.strictEqual(day('2026-12-05T03:00:00Z'), '2026-12-05T00:00:00.000Z');
// Meio do dia: sem ambiguidade
assert.strictEqual(day('2026-12-05T15:00:00Z'), '2026-12-05T00:00:00.000Z');
// Virada de ano pelo mesmo motivo do primeiro caso
assert.strictEqual(day('2027-01-01T02:59:59Z'), '2026-12-31T00:00:00.000Z');

// parseBody (POST): peso arredondado a 1 casa, string numérica aceita, faixa 20–300
assert.strictEqual(parseBody({ weightKg: 72.44 }).data.weightKg, 72.4);
assert.strictEqual(parseBody({ weightKg: '72.46' }).data.weightKg, 72.5);
assert.ok(parseBody({ weightKg: 500 }).error);
assert.ok(parseBody({ weightKg: 19.9 }).error);
assert.ok(parseBody({ weightKg: '72,4' }).error);
assert.ok(parseBody({ weightKg: '' }).error);
assert.ok(parseBody({}).error); // weightKg obrigatório no POST
assert.ok(parseBody(undefined).error);

// measuredAt: default agora; ISO com fuso; até 5 min no futuro
const now = parseBody({ weightKg: 70 }).data;
assert.ok(Math.abs(now.measuredAt.getTime() - Date.now()) < 1000);
assert.strictEqual(now.date.toISOString(), toSaoPauloDate(new Date()).toISOString());
const late = parseBody({ weightKg: 70, measuredAt: '2026-12-05T02:30:00.000Z' }).data;
assert.strictEqual(late.date.toISOString(), '2026-12-04T00:00:00.000Z');
assert.ok(parseBody({ weightKg: 70, measuredAt: '2026-12-05 10:00' }).error);
assert.ok(parseBody({ weightKg: 70, measuredAt: '2026-12-05T10:00:00' }).error); // sem fuso
assert.ok(parseBody({ weightKg: 70, measuredAt: 'xx' }).error);
assert.ok(parseBody({ weightKg: 70, measuredAt: new Date(Date.now() + 10 * 60000).toISOString() }).error);
assert.ok(!parseBody({ weightKg: 70, measuredAt: new Date(Date.now() + 2 * 60000).toISOString() }).error);

// note: vazia vira null, limite de 255
assert.strictEqual(parseBody({ weightKg: 70, note: '  ' }).data.note, null);
assert.strictEqual(parseBody({ weightKg: 70 }).data.note, null);
assert.ok(parseBody({ weightKg: 70, note: 'x'.repeat(256) }).error);
assert.ok(parseBody({ weightKg: 70, note: 123 }).error);

// parseBody parcial (PUT): só os campos enviados
assert.deepStrictEqual(parseBody({}, { partial: true }).data, {});
assert.deepStrictEqual(Object.keys(parseBody({ note: 'oi' }, { partial: true }).data), ['note']);
assert.deepStrictEqual(Object.keys(parseBody({ measuredAt: '2026-12-01T12:00:00Z' }, { partial: true }).data).sort(), ['date', 'measuredAt']);
assert.ok(parseBody({ weightKg: 500 }, { partial: true }).error);

// withDiffs: lista decrescente, diff contra o próximo da lista (ou o "previous" de fora da janela)
const e = (id, day, kg) => ({ id, date: new Date(`${day}T00:00:00Z`), measuredAt: new Date(`${day}T10:00:00Z`), weightKg: kg, note: null });
const out = withDiffs([e(3, '2026-12-05', '72.4'), e(2, '2026-12-03', '72.7'), e(1, '2026-12-01', '73.0')]);
assert.deepStrictEqual(out.map((x) => x.diffFromPrevious), [-0.3, -0.3, null]);
assert.deepStrictEqual(out[0], { id: 3, date: '2026-12-05', measuredAt: '2026-12-05T10:00:00.000Z', weightKg: 72.4, note: null, diffFromPrevious: -0.3 });
assert.strictEqual(withDiffs([e(2, '2026-12-03', '72.7')], e(1, '2026-12-01', '72.0'))[0].diffFromPrevious, 0.7);

console.log('weightController: OK');
process.exit(0); // o pool do prisma segura o event loop

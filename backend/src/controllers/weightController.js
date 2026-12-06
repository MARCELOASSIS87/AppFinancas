const prisma = require('../lib/prisma');

const DAY_MS = 24 * 60 * 60 * 1000;
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;
// ISO 8601 com data, hora e fuso explícito (Z ou ±hh:mm): sem fuso o dia ficaria ambíguo.
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const NUMERIC = /^\d+(\.\d+)?$/;

// Dia civil em São Paulo, via Intl (respeita mudanças de fuso; nada de offset fixo -3).
const SP_DAY = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

// Recebe um instante e devolve o dia civil correspondente em America/Sao_Paulo,
// gravado à meia-noite UTC (mesmo padrão do Ride, que o @@unique([userId, date]) usa).
function toSaoPauloDate(instant) {
  const p = Object.fromEntries(SP_DAY.formatToParts(instant).map(({ type, value }) => [type, value]));
  return new Date(`${p.year}-${p.month}-${p.day}T00:00:00.000Z`);
}

const round1 = (n) => Math.round(n * 10) / 10;

// ?from=/?to= já são dias em SP (YYYY-MM-DD): só ancora à meia-noite UTC, como o Ride.
function dayParam(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return null;
  const d = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

// Valida o payload e devolve os dados prontos para o Prisma, ou uma mensagem de erro.
// partial (PUT): só valida e devolve os campos enviados.
function parseBody(body, { partial = false } = {}) {
  const { weightKg, measuredAt, note } = body ?? {};
  const data = {};

  if (weightKg !== undefined || !partial) {
    const ok = typeof weightKg === 'number' || (typeof weightKg === 'string' && NUMERIC.test(weightKg.trim()));
    const kg = ok ? round1(Number(weightKg)) : NaN;
    if (!Number.isFinite(kg) || kg < 20 || kg > 300) return { error: 'Peso inválido: informe um número entre 20 e 300 kg' };
    data.weightKg = kg;
  }

  if (measuredAt !== undefined || !partial) {
    let instant = new Date();
    if (measuredAt !== undefined) {
      instant = new Date(measuredAt);
      if (typeof measuredAt !== 'string' || !ISO_INSTANT.test(measuredAt) || Number.isNaN(instant.getTime())) {
        return { error: 'Data/hora inválida: use ISO 8601 com fuso (ex.: 2026-12-05T10:42:00.000Z)' };
      }
      if (instant.getTime() > Date.now() + FUTURE_TOLERANCE_MS) return { error: 'Data/hora não pode estar no futuro' };
    }
    data.measuredAt = instant;
    data.date = toSaoPauloDate(instant);
  }

  if (note !== undefined || !partial) {
    if (note != null && typeof note !== 'string') return { error: 'Observação inválida' };
    const text = note?.trim() || null;
    if (text && text.length > 255) return { error: 'Observação deve ter no máximo 255 caracteres' };
    data.note = text;
  }

  return { data };
}

function format(entry, diffFromPrevious) {
  return {
    id: entry.id,
    date: entry.date.toISOString().slice(0, 10),
    measuredAt: entry.measuredAt.toISOString(),
    weightKg: Number(entry.weightKg),
    note: entry.note,
    ...(diffFromPrevious !== undefined && { diffFromPrevious }),
  };
}

// entries em ordem decrescente de date; previous = registro imediatamente anterior ao último da lista (ou null).
function withDiffs(entries, previous = null) {
  return entries.map((entry, i) => {
    const before = entries[i + 1] ?? previous;
    return format(entry, before ? round1(Number(entry.weightKg) - Number(before.weightKg)) : null);
  });
}

// Busca o registro só se for do usuário logado; senão null (vira 404, sem vazar que existe).
async function findOwn(req) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return null;
  return prisma.weightEntry.findFirst({ where: { id, userId: Number(req.userId) } });
}

async function list(req, res) {
  const userId = Number(req.userId);
  const from = req.query.from ? dayParam(req.query.from) : null;
  const to = req.query.to ? dayParam(req.query.to) : null;
  const date = { ...(from && { gte: from }), ...(to && { lte: to }) };

  const entries = await prisma.weightEntry.findMany({
    where: { userId, ...((from || to) && { date }) },
    orderBy: { date: 'desc' },
  });
  // Com ?from=, o mais antigo da lista ainda tem um anterior fora da janela.
  const previous = from
    ? await prisma.weightEntry.findFirst({ where: { userId, date: { lt: from } }, orderBy: { date: 'desc' } })
    : null;

  return res.json(withDiffs(entries, previous));
}

async function summary(req, res) {
  const userId = Number(req.userId);
  const today = toSaoPauloDate(new Date());
  const weekStart = new Date(today.getTime() - 6 * DAY_MS);

  const [count, current, first, week] = await Promise.all([
    prisma.weightEntry.count({ where: { userId } }),
    prisma.weightEntry.findFirst({ where: { userId }, orderBy: { date: 'desc' } }),
    prisma.weightEntry.findFirst({ where: { userId }, orderBy: { date: 'asc' } }),
    prisma.weightEntry.aggregate({
      where: { userId, date: { gte: weekStart, lte: today } },
      _avg: { weightKg: true },
    }),
  ]);

  const point = (e) => (e ? { weightKg: Number(e.weightKg), date: e.date.toISOString().slice(0, 10) } : null);
  const avg = week._avg.weightKg;

  return res.json({
    current: point(current),
    first: point(first),
    totalChange: current ? round1(Number(current.weightKg) - Number(first.weightKg)) : null,
    avg7d: avg == null ? null : round1(Number(avg)),
    count,
  });
}

async function create(req, res) {
  const { data, error } = parseBody(req.body);
  if (error) return res.status(400).json({ error });

  const userId = Number(req.userId);
  const key = { userId_date: { userId, date: data.date } };
  // ponytail: dois POSTs simultâneos no mesmo dia podem ambos responder "created"; inofensivo para 1 pessoa.
  const existing = await prisma.weightEntry.findUnique({ where: key, select: { id: true } });

  const entry = await prisma.weightEntry.upsert({
    where: key,
    create: { ...data, user: { connect: { id: userId } } },
    update: data,
  });

  const [item] = await withDiffsFor(entry);
  return res.status(existing ? 200 : 201).json({ ...item, action: existing ? 'updated' : 'created' });
}

// Formata um registro com o diffFromPrevious calculado contra o anterior do mesmo usuário.
async function withDiffsFor(entry) {
  const previous = await prisma.weightEntry.findFirst({
    where: { userId: entry.userId, date: { lt: entry.date } },
    orderBy: { date: 'desc' },
  });
  return withDiffs([entry], previous);
}

async function update(req, res) {
  const existing = await findOwn(req);
  if (!existing) return res.status(404).json({ error: 'Registro de peso não encontrado' });

  const { data, error } = parseBody(req.body, { partial: true });
  if (error) return res.status(400).json({ error });

  let entry;
  try {
    entry = await prisma.weightEntry.update({ where: { id: existing.id }, data });
  } catch (err) {
    // Índice único (userId, date): o novo measuredAt cai num dia que já tem registro.
    if (err.code === 'P2002') {
      return res.status(409).json({ error: 'Já existe um registro de peso para esse dia' });
    }
    throw err;
  }

  const [item] = await withDiffsFor(entry);
  return res.json(item);
}

async function remove(req, res) {
  const existing = await findOwn(req);
  if (!existing) return res.status(404).json({ error: 'Registro de peso não encontrado' });

  await prisma.weightEntry.delete({ where: { id: existing.id } });
  return res.status(204).send();
}

module.exports = { list, summary, create, update, remove, parseBody, toSaoPauloDate, withDiffs };

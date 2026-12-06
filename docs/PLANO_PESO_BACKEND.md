# Plano — Módulo de Peso (Backend)

> Arquivo de instruções para o Claude Code. Repositório: `AppFinancas` (backend, WSL Ubuntu).
> Siga as etapas **em ordem, uma por vez**. Ao terminar cada etapa: pare, mostre o que mudou (diff resumido + comandos rodados + resultado) e **aguarde aprovação** antes de seguir.

---

## 0. Contexto

O app Família Finanças ganha um novo módulo: **registro de peso**. O usuário logado anota o peso do dia; o sistema registra data e hora automaticamente (editáveis) e mostra o histórico em cards.

Diferenças importantes em relação ao resto do app:

- **Os dados são por usuário.** Hoje transações e corridas são compartilhadas entre todos os usuários. Peso **não**: cada registro pertence a um `userId`, e um usuário **nunca** vê, edita ou exclui o registro de outro.
- **Um registro por dia por usuário.** Se a pessoa se pesar de novo no mesmo dia, o registro do dia é **atualizado** (upsert), não duplicado.
- **"Dia" é definido no fuso `America/Sao_Paulo`**, não em UTC. Um peso registrado às 22h de terça em São Paulo pertence a terça, mesmo que em UTC já seja quarta.

### Regras do projeto (não negociáveis)

- Prisma v7: a URL do datasource fica em `prisma.config.ts`; o adapter é `@prisma/adapter-mariadb`; relações usam a sintaxe `connect`.
- Branch: `main`.
- Rotas ficam sob o prefixo `/api/` (registradas em `app.js`).
- Sem camada de service: rota em `src/routes/weights.js` (`router.use(auth)`) + controller em `src/controllers/weightController.js` falando direto com o Prisma.
- Erros no formato `res.status(N).json({ error: 'mensagem' })`; validação numa função `parseBody()` que retorna `{ data }` ou `{ error }`, como no Ride.
- Id do usuário: `Number(req.userId)`.
- **O `DATABASE_URL` local aponta para o banco de PRODUÇÃO.** Nenhum comando que altere schema ou dados roda sem backup confirmado. Nunca aceite reset do banco.
- **Não refatore** nada fora do escopo deste módulo. Não toque em `Transaction`, `RecurringTransaction`, `Category` nem `Ride`.
- **Não invente estrutura.** Antes de criar arquivos, leia como o projeto já faz e siga o mesmo padrão (nomes, pastas, estilo de rota, tratamento de erro, formato de resposta).

---

## Etapa 1 — Reconhecimento (só leitura, nenhuma alteração)

Leia e me reporte, de forma resumida:

1. `prisma/schema.prisma`: o model `User` (tipo do `id`) e o model `Ride` completo.
2. Como o módulo de **Ride** normaliza datas para evitar problemas de UTC (arquivo e função exatos). Esse mesmo padrão será reutilizado aqui.
3. O middleware de autenticação: onde ele coloca o id do usuário logado (`req.user.id`, `req.userId`, etc.).
4. Estrutura de pastas das rotas/controllers/services do Ride e como as rotas são registradas no `app`/`server`.
5. Como o projeto trata erros e qual formato de resposta JSON usa.
6. Como as migrations rodam em produção (Dockerfile, entrypoint, `deploy.sh`): `prisma migrate deploy` roda sozinho no container ou é manual?
7. Se existe alguma suíte de testes no projeto.

**Pare aqui e me mostre o relatório.** Se algo deste plano conflitar com o que você encontrou, aponte o conflito em vez de decidir sozinho.

---

## Etapa 2 — Model Prisma + migration

Adicione ao `schema.prisma` (ajuste o tipo de `userId` ao tipo real de `User.id` encontrado na etapa 1):

```prisma
model WeightEntry {
  id         Int      @id @default(autoincrement())
  userId     Int
  user       User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  date       DateTime                     // dia civil em America/Sao_Paulo, gravado à meia-noite UTC (mesmo padrão do Ride)
  measuredAt DateTime                     // instante exato da pesagem, em UTC
  weightKg   Decimal  @db.Decimal(5, 1)   // ex.: 72.4
  note       String?  @db.VarChar(255)
  createdAt  DateTime @default(now())
  updatedAt  DateTime @updatedAt

  @@unique([userId, date])
  @@index([userId, measuredAt])
}
```

E a relação inversa no `User`:

```prisma
weightEntries WeightEntry[]
```

Notas:

- Sem `@@map`: a tabela se chama `WeightEntry`, como as demais.
- `onDelete: Cascade` é intencional: o peso é dado pessoal do usuário e não faz sentido mantê-lo sem dono.

Comandos (o banco é o de produção):

1. **Confirmar backup recente do banco.** Sem backup, não prossiga.
2. Gerar a migration **sem aplicar**:
   ```bash
   npx prisma migrate dev --name add_weight_entries --create-only
   ```
   Se o Prisma pedir reset do banco ou acusar drift: **responda NÃO, pare e me mostre a mensagem.**
3. Mostre o SQL gerado na pasta da migration. **Pare e aguarde aprovação.**

---

## Etapa 3 — Utilitário de data

O `normalizeDate()` do Ride só corta a string e não converte fuso, então não serve aqui. Crie `toSaoPauloDate` **dentro de `weightController.js`, exportada para teste** (mesmo padrão do Ride):

- `toSaoPauloDate(instant: Date): Date`: recebe um instante UTC e devolve o dia civil correspondente em `America/Sao_Paulo`, **gravado à meia-noite UTC** (igual ao Ride).
- Use `Intl.DateTimeFormat` com `timeZone: 'America/Sao_Paulo'`. **Não** use offset fixo `-3`.
- Não adicione bibliotecas novas (moment, dayjs, date-fns-tz) sem me perguntar.

Casos que precisam dar certo:

| measuredAt (UTC)       | Dia esperado (SP) |
|------------------------|-------------------|
| 2026-12-05T02:30:00Z   | 2026-12-04        |
| 2026-12-05T03:00:00Z   | 2026-12-05        |
| 2026-12-05T15:00:00Z   | 2026-12-05        |

Escreva `src/controllers/weightController.test.js` no mesmo estilo de `rideController.test.js` (`assert`, roda com `node src/controllers/weightController.test.js`) e mostre a saída. **Pare e aguarde aprovação.**

---

## Etapa 4 — Rotas da API

Todas as rotas são **protegidas** pelo middleware de auth existente. O `userId` vem **sempre do token**, nunca do body ou da query.

### Contrato da API (idêntico ao do plano do web)

Base: `/api/weights`

#### `GET /weights`
Lista os registros do usuário logado, do mais recente para o mais antigo.
Query opcional: `from=YYYY-MM-DD`, `to=YYYY-MM-DD` (dias em SP, inclusivos).

```json
[
  {
    "id": 12,
    "date": "2026-12-05",
    "measuredAt": "2026-12-05T10:42:00.000Z",
    "weightKg": 72.4,
    "note": "depois do treino",
    "diffFromPrevious": -0.3
  }
]
```

- `weightKg` sai como **number**, não como string ou objeto Decimal. Converta explicitamente.
- `date` sai como string `YYYY-MM-DD`.
- `diffFromPrevious` = peso deste registro menos o peso do registro anterior (o dia imediatamente anterior que tenha registro), arredondado a 1 casa. `null` para o primeiro registro.

#### `GET /weights/summary`

```json
{
  "current": { "weightKg": 72.4, "date": "2026-12-05" },
  "first":   { "weightKg": 78.0, "date": "2026-10-01" },
  "totalChange": -5.6,
  "avg7d": 72.7,
  "count": 41
}
```

- `current` é o registro mais recente; `first` é o mais antigo.
- `totalChange` = `current - first`, com 1 casa decimal.
- `avg7d` = média dos registros cujo `date` está entre **hoje-6 e hoje** (7 dias civis em SP), com 1 casa decimal. `null` se não houver nenhum registro nesse período.
- Sem registros: `current`, `first`, `totalChange` e `avg7d` vêm `null`, e `count` vem 0.

#### `POST /weights` (upsert do dia)
Body:
```json
{ "weightKg": 72.4, "measuredAt": "2026-12-05T10:42:00.000Z", "note": "opcional" }
```
- `measuredAt` é opcional; se ausente, usa o instante atual do servidor.
- Calcula `date = toSaoPauloDate(measuredAt)`.
- Se já existe registro para `(userId, date)`, **atualiza** e responde `200`. Se não existe, **cria** e responde `201`.
- Resposta: o registro no mesmo formato do item do `GET /weights`, mais `"action": "created" | "updated"`.
- Use `prisma.weightEntry.upsert` com a chave única `userId_date`.

#### `PUT /weights/:id`
Body: qualquer subconjunto de `{ weightKg, measuredAt, note }`.
- Só altera registros com `id` **e** `userId` do usuário logado. Se não achar, responde `404`, inclusive quando o registro existe mas é de outro usuário (não vaze a existência dele).
- Se mudar `measuredAt` para um dia que **já tem outro registro** do mesmo usuário, responde `409` com mensagem clara.

#### `DELETE /weights/:id`
- Mesma regra de dono: `404` se não for do usuário. Sucesso: `204`.

### Validação (POST e PUT)

| Campo        | Regra |
|--------------|-------|
| `weightKg`   | número, entre 20 e 300; arredondar para 1 casa decimal antes de salvar. Aceitar string numérica com ponto. |
| `measuredAt` | ISO 8601 válido; não pode estar mais de 5 minutos no futuro. |
| `note`       | string, até 255 caracteres; string vazia vira `null`. |

Erro de validação: `400`, no formato de erro que o projeto já usa.

### Organização

Siga exatamente a estrutura do Ride: `src/routes/weights.js` + `src/controllers/weightController.js`. Registre em `app.js` junto das outras, como `/api/weights`.

**Pare e aguarde aprovação.**

---

## Etapa 5 — Teste manual com curl

Os testes rodam contra o banco de **produção**: use o usuário do Marcelo como principal e apague tudo no final. Gere um token pelo login e rode, mostrando as saídas:

1. `POST /weights` sem `measuredAt` → `201`, `action: "created"`.
2. `POST /weights` de novo no mesmo dia com outro peso → `200`, `action: "updated"`, e `GET /weights` mostra só 1 registro do dia.
3. `POST /weights` com `measuredAt` de ontem → `201`.
4. `GET /weights` → ordem decrescente e `diffFromPrevious` correto.
5. `GET /weights/summary` → valores conferem.
6. `PUT` mudando a data para um dia que já tem registro → `409`.
7. `POST` com `weightKg: 500` → `400`.
8. **Isolamento:** com o token do **outro usuário**, `GET /weights` não traz os registros do primeiro, e `PUT`/`DELETE` no id do primeiro → `404`.
9. `DELETE` → `204`.

Apague os dados de teste no final. **Pare e aguarde aprovação.**

---

## Etapa 6 — Deploy

A migration já foi aplicada na Etapa 2 (banco de produção), então aqui só sobe o código.

1. Commit via `./git-flow.sh` (branch `main`). Mensagem sugerida: `feat(weights): módulo de registro de peso por usuário`. O plano vai junto, em `docs/`.
2. No servidor: `./deploy.sh`.
3. Smoke test: `GET https://apifinancas.locapocos.com.br/api/weights/summary` com token válido → `200`.

## Fora do escopo (não implementar)

- Meta de peso
- Gráfico/endpoint de série para gráfico
- Altura/IMC
- Qualquer alteração no app mobile (descontinuado)
- Compartilhar os registros de peso entre usuários

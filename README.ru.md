# @hoshinotatsuya/pg-migrate

[![npm](https://img.shields.io/npm/v/@hoshinotatsuya/pg-migrate.svg)](https://www.npmjs.com/package/@hoshinotatsuya/pg-migrate)
[![CI](https://github.com/HoshinoTatsuya/pg-migrate/actions/workflows/ci.yml/badge.svg)](https://github.com/HoshinoTatsuya/pg-migrate/actions/workflows/ci.yml)

[English version](README.md) · [Changelog](CHANGELOG.md)

Когда миграции drizzle-kit применяются на деплое, две реплики могут мигрировать одновременно, миграция может без
предела ждать за чужой открытой транзакцией, а каждый следующий деплой рапортует об успехе поверх INVALID-индекса,
который оставил упавший `CREATE INDEX CONCURRENTLY` (повтор с `IF NOT EXISTS` проходит, ничего не построив); pg-migrate выполняет тот же каталог drizzle-kit под advisory-локом и
`lock_timeout` и отказывает на INVALID-индексе до любых изменений.

Из командной строки (CI, задание Kubernetes, release-фаза), адрес подключения — в `DATABASE_URL`:

```sh
npm i -D @hoshinotatsuya/pg-migrate
npx --no-install pg-migrate migrate --folder ./drizzle --lock-key myapp:schema-migrations
```

`drizzle-orm` и `pg` — peer-зависимости: используются те, что уже стоят в проекте. Не перечисляйте их в этой команде:
`npm i -D` перенесёт их из `dependencies` в `devDependencies`, и образ, собранный с `--omit=dev`, останется без них. Если
сама миграция запускается в таком образе, ставьте pg-migrate без `-D`.

Код выхода говорит, что произошло (0 — готово, 3 — нет подключения, 4 — не дождались лока, 5 — отказ до любых
изменений, 6 — упало, применённые шаги перечислены, 7 — исход неизвестен, …), а `--json-file` пишет отчёт JSON с
версией ([Командная строка](#командная-строка)). Или из кода:

<!-- example: examples/deploy-step.ts -->
```ts
import { connectWithRetry, runMigrations } from '@hoshinotatsuya/pg-migrate';

/** The deploy step that runs before the new version starts (Kubernetes job, init container, release phase). */
export async function deploy(databaseUrl: string): Promise<void> {
  const client = await connectWithRetry({ connectionString: databaseUrl }, 60_000, 2_000, console.log);
  try {
    await runMigrations(client, {
      lockKey: 'billing:schema-migrations', // a second replica waits here instead of migrating in parallel
      migrationsFolder: './drizzle', // the drizzle-kit output folder, 0.x or 1.x layout
      log: console.log,
    });
  } finally {
    await client.end();
  }
}
```

## Почему не X?

pg-migrate — исполнитель для готового каталога drizzle-kit. Он не генерирует миграции и не имеет своего формата
миграций: их по-прежнему пишет drizzle-kit, а шаги в транзакции применяет собственный мигратор drizzle-orm.

| | `migrate()` drizzle, drizzle-orm 0.45 | `migrate()` drizzle, drizzle-orm 1.0 (rc) | pg-migrate |
|---|---|---|---|
| два мигратора разом | лока нет ([#874](https://github.com/drizzle-team/drizzle-orm/issues/874), открыт) | лока нет (в 1.0.0-rc.6 лока нет; [PR #6451](https://github.com/drizzle-team/drizzle-orm/pull/6451) закрылся без ревью, когда удалили его базовую ветку) | сессионный advisory-лок, потолок ожидания, держатель в логе |
| таблицу держит длинная транзакция | `lock_timeout` не задаётся: ожидание длится столько, сколько позволяет настройка сервера | так же | `lock_timeout` задаётся после взятия advisory-лока |
| миграция влита после более новой | молча пропускается на каждом деплое 0.45, а первый деплой после перехода на 1.x применяет её не по порядку | применяется не по порядку, молча (`check` и `generate` в drizzle-kit 1.0 отказывают на ветках с конфликтующими изменениями; `migrate()` порядок не проверяет) | отказ с именами; на 1.x `allowOutOfOrder` применяет её |
| INVALID-индекс после упавшего `CREATE INDEX CONCURRENTLY` | не проверяется | не проверяется | отказ до любых изменений с командой исправления; индекс, который прямо сейчас строит другая сессия, и индекс из `ignoreInvalidIndexes` отказа не вызывают |
| `CREATE INDEX CONCURRENTLY` в миграции | падает: все ожидающие миграции идут одной транзакцией ([#860](https://github.com/drizzle-team/drizzle-orm/issues/860), открыт) | до 1.0.0-rc.6 так же; с rc.7 (ещё не опубликован) файл с первой строкой `-- drizzle:no-transaction` идёт оператор за оператором и продолжается с места остановки | заголовок `-- pg-migrate:no-transaction` или собственная строка drizzle `-- drizzle:no-transaction`; после сборки проверяется, что индекс не остался INVALID и не был пропущен по имени |
| что нужно | ничего, кроме drizzle-orm | ничего, кроме drizzle-orm | drizzle-orm и `pg` (только node-postgres), одна сессия: прямое подключение или пулер в session mode |

Другие инструменты для безопасных миграций Postgres решают соседние задачи. Каждая строка — по документации или
исходникам самого инструмента (прочитано 2026-12-07; drizzle-kit 0.31.11):

| Инструмент | Что это | Где он делает больше pg-migrate | С каталогом drizzle-kit |
|---|---|---|---|
| [`drizzle-kit migrate`](https://orm.drizzle.team/docs/drizzle-kit-migrate) | CLI drizzle: читает каталог и таблицу миграций, применяет новое | никаких лишних зависимостей; с 0.31.11 `drizzle-kit check` предупреждает о метках времени в журнале, из-за которых миграцию пропустят (это предупреждение: код возврата не меняется), а если два снимка ссылаются на одного родителя, выходит с кодом 1; в drizzle-kit 1.0 `check` и `generate` отказывают на миграциях веток, чьи изменения не коммутируют («Conflicting migrations detected», `generate --fix-conflicts`) | тот же мигратор, что и `migrate()` (с драйвером `pg` drizzle-kit 0.31.11 импортирует его из `drizzle-orm/node-postgres/migrator`), так что строки первой таблицы относятся и к нему; `repro/5-drizzle-kit-migrate.mjs` прогоняет две из них через `drizzle-kit migrate` 0.31.11 и 1.0.0-rc.6 (два прогона разом, поздно влитая миграция) с теми же исходами |
| [squawk](https://squawkhq.com/docs/) | линтер SQL миграций, обычно на пул-реквестах | десятки правил до того, как что-либо запустится: `require-concurrent-index-creation`, `adding-not-nullable-field`, [`require-lock-timeout`](https://squawkhq.com/docs/require-lock-timeout) и другие | дополняет: squawk проверяет `.sql` от drizzle-kit в CI, pg-migrate применяет их при деплое. Два правила требуют решения: `require-lock-timeout` ругается на каждый файл без своего `SET lock_timeout` (с pg-migrate его ставит исполнитель, правило стоит выключить), а [`prefer-robust-stmts`](https://squawkhq.com/docs/prefer-robust-stmts) советует `IF NOT EXISTS`, и для сборки `CONCURRENTLY` это безопасно только потому, что pg-migrate, прежде чем записать шаг, проверяет, что индекс, пропущенный Postgres по имени, валиден и совпадает с оператором по определению |
| [pgroll](https://github.com/xataio/pgroll) | миграции без простоя с откатом: представления отдают старую и новую схему одновременно, команды `start`, `complete`, `rollback` | настоящие изменения колонок без простоя и мгновенный откат, которые фазы expand/contract в pg-migrate оставляют вам; `lock_timeout` по умолчанию (500 мс, [`--lock-timeout`](https://github.com/xataio/pgroll/blob/main/docs/cli/README.md)); пакетный бэкфилл | оставляет drizzle-kit генератором, по [гайду pgroll для ORM](https://github.com/xataio/pgroll/blob/main/docs/guides/orms.mdx): каждый сгенерированный `.sql` переводится [`pgroll convert`](https://github.com/xataio/pgroll/blob/main/docs/cli/convert.mdx), и применяет pgroll свои файлы, а не каталог |
| [Atlas](https://atlasgo.io/versioned/apply) | схема как код и версионированные миграции; документация drizzle называет его [вариантом 6](https://orm.drizzle.team/docs/migrations) (`drizzle-kit export`, затем Atlas) | `migrate apply` берёт advisory-лок (второй прогон ждёт до `--lock-timeout`, по умолчанию 10 с, и падает); `-- atlas:txmode none` на файл для `CONCURRENTLY`; по умолчанию отказывает на файле старше последнего применённого (`--exec-order linear`); `atlas migrate lint` (входит в платный [Atlas Pro](https://atlasgo.io/versioned/lint)) | заменяет каталог: Atlas планирует по схеме, которую выгружает drizzle-kit, и применяет свой каталог миграций |
| [reshape](https://github.com/fabianlindfors/reshape) | та же модель, что у pgroll: представления и триггеры держат старую и новую схему рабочими во время выкатки, команды `migration start`, `complete` и `abort`; миграции в TOML или JSON | изменения схемы без простоя, как у pgroll | заменяет каталог своими файлами миграций |
| [graphile-migrate](https://github.com/graphile/migrate) | SQL-миграции только вперёд, с `current.sql`, `watch` и `commit` | быстрая итерация локально; отказывает, если закоммиченную миграцию изменили (по хешу; pg-migrate в этом случае лишь пишет строку в лог); `--! no-transaction`; `migrate` идёт под `pg_try_advisory_lock`, и второй прогон сразу падает ([`src/pgReal.ts`](https://github.com/graphile/migrate/blob/main/src/pgReal.ts)) | заменяет миграции drizzle-kit, а не запускает их |
| несколько строк вокруг `migrate()` | опрос `pg_try_advisory_lock` в своём скрипте деплоя и `SET LOCAL lock_timeout` в файлах миграций | никаких зависимостей | хватает, пока ни одной миграции не нужен `CONCURRENTLY` (drizzle до 1.0.0-rc.6 включительно) и ветки вливаются по порядку; лок именно опрашивайте: сессия, ждущая в `pg_advisory_lock`, держит снимок, и `CREATE INDEX CONCURRENTLY` под этим локом встаёт с ней во взаимную блокировку (40P01) и оставляет INVALID-индекс; `SET` без `LOCAL` переживает миграцию на соединении из пула; drizzle гонит все ожидающие миграции одной транзакцией (с 1.0.0-rc.7 — каждую в своей), а INVALID-индексы и порядок влитых миграций эти строки не проверяют |

Лок миграций сам по себе не новость: [Flyway](https://github.com/flyway/flyway/blob/main/flyway-database/flyway-database-postgresql/src/main/java/org/flywaydb/database/postgresql/PostgreSQLAdvisoryLockTemplate.java),
[Prisma Migrate](https://www.prisma.io/docs/orm/prisma-migrate/workflows/development-and-production) и
[node-pg-migrate](https://salsita.github.io/node-pg-migrate/cli) берут advisory-лок, а
[Liquibase](https://docs.liquibase.com/secure/user-guide-5-1/what-is-the-database-changelog-lock-table) — таблицу-замок.
Но они применяют миграции своего формата, а не каталог и таблицу миграций drizzle-kit. Остальные проверки тоже не
новы: в Rails [strong_migrations](https://github.com/ankane/strong_migrations) ставит `lock_timeout`, повторяет
операцию по нему (`lock_timeout_retries`) и умеет удалить невалидный индекс перед повторным запуском миграции
(`remove_invalid_indexes`), а [safe-pg-migrations](https://github.com/doctolib/safe-pg-migrations) ставит
`lock_timeout` и повторяет упавший по нему оператор до пяти раз. pg-migrate переносит эти идеи на каталог drizzle-kit.

Если вы начинаете с нуля и вам нужны изменения колонок без простоя, pgroll или reshape подойдут лучше; если готовы
отдать миграции другому инструменту, Atlas закрывает и лок, и транзакции по файлам, и линтинг. Если хотите
оставить drizzle-kit источником миграций, pg-migrate вместе со squawk закрывают и деплой, и ревью.

**Проверьте сами.** [`repro/`](repro/README.md) воспроизводит четыре строки первой таблицы на одноразовом Postgres
одной командой (`sh repro/run.sh`): INVALID-индекс после упавшего `CREATE INDEX CONCURRENTLY` и его повтора с
`IF NOT EXISTS`, два мигратора разом, очередь блокировок за длинной транзакцией и миграцию, влитую после более новой
(в том числе переход такой базы на drizzle-orm 1.x), — каждую сначала с `migrate()` drizzle-orm (0.45.4 и
1.0.0-rc.6), потом с pg-migrate; пятый скрипт прогоняет две из них через `drizzle-kit migrate` (0.31.11 и
1.0.0-rc.6). Описание в `repro/README.md`
на английском.

## Что делает

- Применяет каталог drizzle-kit 0.x или 1.x собственным мигратором drizzle, с его хэшами и таблицей миграций, так
  что база после drizzle и база после pg-migrate совпадают ([Требования](#требования)).
- Берёт сессионный advisory-лок с потолком ожидания, проверяет, что его держит своя серверная сессия, затем задаёт
  `lock_timeout`; по выбору — повторы на 55P03
  ([`runMigrations`](#runmigrationsclient-options--promisemigrationreport)).
- Отказывает до любых изменений на INVALID-индексах (кроме того, что прямо сейчас строит другая сессия) и на
  миграциях, которые drizzle пропустил бы (0.45) или применил
  не по порядку (1.x) ([Поведение при отказе](#поведение-при-отказе)).
- Выполняет миграцию вне транзакции (`CREATE INDEX CONCURRENTLY`) или порциями (бэкфиллы) по строке заголовка в
  файле миграции ([Заголовки файлов миграций](#заголовки-файлов-миграций)).
- Фазы expand/contract для выкатки, когда старый и новый код работают рядом
  ([Заголовки файлов миграций](#заголовки-файлов-миграций)).
- План без применения с блокировкой каждого оператора и сверка схемы со снимками drizzle-kit (0.x и 1.x)
  ([`planMigrations`](#planmigrationsclient-options-и-formatmigrationplanplan),
  [`detectSchemaDrift`](#detectschemadriftclient--migrationsfolder-schema-ignoretables-migrationsschema-migrationstable-)).
- Те же миграции по схеме на арендатора
  ([`runMigrationsForSchemas`](#runmigrationsforschemasclient--schemas-continueonerror-migrateoptions-)).
- Инструмент командной строки `pg-migrate migrate|plan|drift`: подключение только из окружения, свой код выхода на
  каждый исход, отчёт JSON со схемой JSON Schema в пакете, готовый шаг GitHub Actions
  ([Командная строка](#командная-строка)).

## Содержание

- [Отказы деплоя по одному](#отказы-деплоя-по-одному)
- [Требования](#требования)
- [Командная строка](#командная-строка)
- [Быстрый старт](#быстрый-старт)
- [API](#api)
- [Гарантии и пределы](#гарантии-и-пределы)
- [Поведение при отказе](#поведение-при-отказе)
- [Тесты и разработка](#тесты-и-разработка)

## Отказы деплоя по одному

`migrate()` drizzle-orm хорош на ноутбуке. На деплое он встречает две реплики, стартующие разом, длинную транзакцию
на таблице, упавший `CREATE INDEX CONCURRENTLY`, ветку миграций, влитую после более новой, и под, убитый посреди
прогона. Пакет выполняет те же миграции (тот же каталог, та же таблица миграций, те же хэши) и:

| Проблема | Что делает пакет |
|---|---|
| два мигратора разом | сессионный advisory-лок; второй ждёт с потолком (`lockWaitMs`) и раз в 30 с пишет, кто держит лок |
| миграция бесконечно ждёт за длинной транзакцией и блокирует все запросы в очереди за ней | `lock_timeout` (5 с; 10 мин для шагов вне транзакции) после взятия лока; по выбору — повтор на 55P03 |
| INVALID-индекс после упавшего `CREATE INDEX CONCURRENTLY` | отказ до любых изменений с точной командой `REINDEX`/`DROP` (`DROP`, если его создаёт ещё не применённая миграция без `IF NOT EXISTS`; `ATTACH PARTITION` для секционированного индекса, созданного `ON ONLY`); индекс, который прямо сейчас строит другая сессия, отказа не вызывает |
| `CREATE INDEX … IF NOT EXISTS` пропускает любое отношение с этим именем: INVALID-индекс, валидный индекс с другим определением | шаг вне транзакции записывается, только если индекс, на котором Postgres остановился, валиден и совпадает по определению с оператором, в какой бы схеме он ни был |
| drizzle 0.45 молча пропускает миграцию с меткой старше последней применённой; drizzle 1.x молча применяет её не по порядку | отказ с именами таких миграций (на 1.x `allowOutOfOrder` применяет их со строкой в логе) |
| `CREATE INDEX CONCURRENTLY` нельзя в транзакции (drizzle до 1.0.0-rc.6 включительно гонит всё одной) | заголовок `-- pg-migrate:no-transaction` или собственный `-- drizzle:no-transaction`: оператор за оператором в автокоммите, запись в таблицу миграций как у drizzle |
| бэкфилл `UPDATE` блокирует таблицу целиком | `-- pg-migrate:batched`: порциями, пока не затронет ноль строк, с необязательным потолком числа прогонов (`max=N`) |
| новому коду на время выкатки нужна старая схема | фазы expand/contract |
| «Failed query: …» без причины | сообщение, `detail` и `hint` Postgres в тексте ошибки |
| сессия мёртвого пода или разрыв сервером роняют или вешают деплой | `signal`, обработчик `'error'`, уборка, которая не прячет исходный отказ |

Плюс план без применения с блокировкой каждого оператора, сверка схемы со снимками drizzle-kit и запуск по схемам
арендаторов.

## Требования

- Node.js ≥ 24; Postgres 15, 16, 17, 18, 19 (полный набор идёт на каждой; ниже 15 не проверялся); `pg ^8.18.0` (node-postgres), необязательно `@types/pg >=8.15.0`.
- `drizzle-orm >=0.45.2 <0.46 || >=1.0.0-rc.6 <2` с drizzle-kit той же линии. Раскладка каталога обязана совпадать
  с установленным drizzle-orm: каждая линия drizzle читает только свою раскладку, поэтому всё остальное — отказ до
  первого запроса (каталог с обеими раскладками или ни с одной — тоже).
- Пакет CommonJS с декларациями типов. drizzle-orm 1.x только ESM; пакет загружает его через `require()`
  ES-модулей в Node. Публичные типы не упоминают типов drizzle, а исходники проверяются компилятором против обеих
  линий.

```sh
pnpm add @hoshinotatsuya/pg-migrate drizzle-orm pg
pnpm add -D drizzle-kit @types/pg
```

| | drizzle-orm 0.45 + drizzle-kit 0.x | drizzle-orm 1.x (1.0.0-rc.6 и новее) + drizzle-kit 1.x |
|---|---|---|
| каталог | `meta/_journal.json` + `NNNN_name.sql` (+ `meta/NNNN_snapshot.json`) | папка на миграцию: `<14-значная метка UTC>_<name>/migration.sql` + `snapshot.json` |
| таблица миграций | `id, hash, created_at` | `id, hash, created_at, name, applied_at`, с 1.0.0-rc.7 ещё `error_statement, error, applied_statements` (ниже); таблица 0.45 обновляется на месте при первом прогоне (ниже) |
| какие миграции ожидают | новее последнего применённого `created_at` | каждая, чьего имени нет в таблице или чья строка говорит, что миграция остановилась на полпути |
| миграция старше последней применённой | отказ: drizzle 0.45 пропускал бы её на каждом деплое (а первый деплой после перехода на 1.x применил бы её не по порядку) | по умолчанию отказ: drizzle применил бы её не по порядку; `allowOutOfOrder: true` применяет её со строкой в логе |
| шаги поверх меток, которые не растут в порядке каталога | отказ (drizzle пропустил бы внутри шага) | разрешено (шаг применяется по именам) |
| `planMigrations(...).outOfOrder` | всегда пусто | ожидающие миграции старше последней применённой |
| `detectSchemaDrift` | снимок последней применённой миграции | схема, восстановленная из базового снимка и дельт применённых миграций (ниже) |
| тесты | весь набор (`jest.config.js`) | весь набор ещё раз (`jest.drizzle-1.config.js`), плюс настоящий каталог drizzle-kit 1.0.0-rc.6 против собственного `migrate()` drizzle в обе стороны |

**Таблица миграций 0.45 под drizzle-orm 1.x** обновляется на месте, как это делает сам drizzle-orm 1.x: добавляются
колонки `name` и `applied_at`, и каждая строка получает имя своей миграции каталога по правилам самого drizzle
(`created_at` строки, усечённый до целых секунд, затем хэш). pg-migrate делает это сам, под своим advisory-локом,
одной транзакцией, после проверок-отказов и до `beforeMigrate`: drizzle обновляет таблицу по списку миграций, который
ему передали, а pg-migrate передаёт по одному шагу. Обновление выбрано вместо отказа, потому что оно аддитивное:
drizzle-orm 0.45 по-прежнему читает и пишет обновлённую таблицу (он выбирает и вставляет только `id, hash,
created_at`), так что откат приложения продолжает работать (если ни одна миграция не остановилась на полпути, см. ниже). Два случая — отказ, и ничего не меняется: строка, которой
не соответствует ни одна миграция каталога (drizzle тоже отказывает; обычно это другое приложение на той же таблице),
и, после обновления, строка без имени, чей хэш — миграция, не применённая по имени (её записала откатанная версия на
0.45; drizzle 1.x применил бы эту миграцию второй раз). Отказ печатает `UPDATE`, который записывает имя.

**`detectSchemaDrift` на каталоге drizzle-kit 1.x** восстанавливает схему сам. drizzle-kit 1.x пишет полный снимок
только для первой миграции; каждый следующий `snapshot.json` — список изменений относительно родителя (создания,
удаления, изменения и переименования, которые переносят ссылающиеся на переименованное сущности; несколько
родителей после слияния). pg-migrate проигрывает их в порядке drizzle-kit для миграций, ПРИМЕНЁННЫХ в базе, без
установленного drizzle-kit: переименованные таблицы, колонки, перечисления и схемы уносят с собой свои колонки,
индексы и ограничения, а две ветки, применённые до миграции слияния, учитываются обе. Восстановление сверено
сущность за сущностью с восстановлением самого drizzle-kit 1.0.0-rc.6 на настоящем каталоге (переименования всех
видов, удаления, слияние, custom-миграция). Всё, что проиграть нельзя, — отказ, а не неполная схема: версия снимка
не 10 (старые каталоги — `drizzle-kit up`), тип сущности, которого нет в drizzle-kit 1.0, отсутствующий родитель,
миграция, применённая без своего родителя. Каталог миграции без `snapshot.json` (написанный вручную) не входит в
историю, как и для самого drizzle-kit, поэтому то, что он изменил, показывается как расхождение.

**Миграция, остановившаяся на полпути.** С 1.0.0-rc.7 drizzle записывает миграцию `-- drizzle:no-transaction` оператор
за оператором: строка появляется в таблице до того, как миграция применена, а `applied_statements` хранит сделанное.
pg-migrate не считает такую строку применённой. Он продолжает после сделанных операторов, с теми же хэшами, что у
drizzle, поэтому любой из двух миграторов может закончить начатое другим; план показывает только оставшиеся операторы.
Если упал оператор, который строил индекс, INVALID-индекс надо удалить, а не перестраивать: drizzle-kit пишет его без
`IF NOT EXISTS`, и повтор упал бы с «already exists». Отказ печатает команду `DROP INDEX`.
Если соединение оборвалось после оператора, но до записи о нём, узнать, что он применён, не может никто: следующий
прогон повторит его и упадёт с «already exists» (у drizzle тот же пробел). Проверьте базу и допишите оператор в
`applied_statements` или удалите то, что он создал. Если не удалась сама запись (таблица миграций заблокирована), ошибка
печатает готовый `UPDATE`.

Если сделанный оператор с тех пор изменили или первую строку убрали, прогон отвергается до любых изменений (причина
`partially-applied`). pg-migrate 0.12 и раньше считал такую строку применённой и пропускал остаток миграции: обновите
pg-migrate раньше, чем drizzle-orm до 1.0.0-rc.7. После отката на drizzle-orm 0.45 такая строка — отказ: 0.45 считает её
применённой, поэтому сначала закончите миграцию на 1.x.

**Одна транзакция на шаг.** С 1.0.0-rc.7 drizzle применяет каждую миграцию в своей транзакции. pg-migrate на всех
версиях держит своё правило: идущие подряд ожидающие транзакционные миграции — один шаг, одна транзакция, и применяются
все или ни одна (миграция вне транзакции или порционная между ними начинает новый шаг), если не задан `transactionPerMigration`. Исключение — шаг с файлом, который сам завершает транзакцию (`COMMIT`, обычно
чтобы вынести из неё `CREATE INDEX CONCURRENTLY`): тогда pg-migrate оставляет транзакции за drizzle, и закоммиченное до
отказа остаётся, и ошибка об этом говорит.
Одно следствие: значение, добавленное через `ALTER TYPE … ADD VALUE`, нельзя использовать до коммита. Если миграция,
которая его использует, ожидает в том же прогоне, Postgres отвечает «unsafe use of new value», и шаг откатывается
(Postgres 17 и новее разрешает это для типа, созданного в том же шаге). drizzle до 1.0.0-rc.6 включительно падает так
же, с rc.7 это работает. Для такого прогона задайте `transactionPerMigration: true` (`--transaction-per-migration`).

**drizzle-orm 1.x — релиз-кандидат** (`latest` в npm всё ещё 0.45). Поддержка 1.x проверена на 1.0.0-rc.6. rc.7 ещё не
опубликован: его таблица и протокол взяты из исходников ветки (прочитано 2026-12-22) и проверены против отдельной их
реализации, а не против самого пакета. Внутренности, на которые опирается pg-migrate (`migrate` из
`drizzle-orm/pg-core`, форма таблицы миграций), могут ещё измениться до 1.0.

## Командная строка

В пакете есть bin `pg-migrate` поверх той же библиотеки: скрипт деплоя писать не нужно. Поставьте его рядом с
drizzle-orm (в devDependencies, чтобы версию закрепил lock-файл; без `-D`, если он запускается в образе, собранном с
`--omit=dev`) и запускайте установленную копию:

```sh
npm i -D @hoshinotatsuya/pg-migrate
npx --no-install pg-migrate migrate --folder ./drizzle --lock-key myapp:schema-migrations
npx --no-install pg-migrate plan --folder ./drizzle --fail-if-pending   # exit 10, если что-то не применено
npx --no-install pg-migrate plan --folder ./drizzle --fail-if-edited    # exit 10, если применённую миграцию изменили
npx --no-install pg-migrate drift --folder ./drizzle                    # exit 10 при расхождении
```

<!-- cli-help: pg-migrate --help -->
```text
Usage: pg-migrate <command> [options]

Runs a drizzle-kit migrations folder with drizzle's own migrator, under an advisory lock
and lock_timeout, refusing INVALID indexes and skipped or out-of-order migrations before
any change.

Commands:
  migrate   apply pending migrations
  plan      show what migrate would run and the lock each statement takes (read-only)
  drift     compare the database with the drizzle-kit snapshots of the applied migrations

Connection (never on the command line):
  --url-env NAME             env var with the connection URL (default: DATABASE_URL);
                             a URL without password plus PGPASSWORD also works
  --pg-env                   use PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE instead
  --connect-timeout-ms N     keep retrying until N ms (default: 60000)

Common:
  --folder DIR               the drizzle-kit output folder (required)
  --migrations-schema NAME   journal schema (default: drizzle)
  --migrations-table NAME    journal table (default: __drizzle_migrations)
  --project-dir DIR          where drizzle-orm is resolved from (default: current directory)
  --format text|json         result on stdout (default: text); --json is short for --format json
  --json-file PATH           also write the JSON report to PATH
  --log-format text|json     progress lines on stderr (default: text)
  --debug                    stack traces in error output (secrets still removed)
  -h, --help                 this text; `pg-migrate <command> --help` for the command's options
  -v, --version              versions of pg-migrate, drizzle-orm (and where from), Node.js

Exit codes:
  0 done   2 usage   3 cannot connect   4 lock wait exceeded   5 refused before any change
  6 failed during a migration (state reported)   7 outcome unknown (run `plan` before retrying)
  8 interrupted (state reported)   10 drift found / pending or edited (plan --fail-if-…)
  11 drift could not be determined   1 internal error
```

<!-- cli-help: pg-migrate migrate --help -->
```text
Usage: pg-migrate migrate --folder DIR --lock-key KEY [options]

Applies pending migrations under the advisory lock.

  --lock-key KEY                       advisory lock key, one per application sharing the
                                       database (required; use the key of your current
                                       deploy script when switching to the CLI)
  --lock-key-hash hashtext|int8        (default: hashtext)
  --lock-wait-ms N                     ceiling on waiting for the lock (default: 900000)
  --lock-poll-ms N                     (default: 2000)
  --lock-timeout-ms N                  lock_timeout of migration statements (default: 5000)
  --no-transaction-lock-timeout-ms N   lock_timeout of no-transaction steps (default: 600000)
  --lock-timeout-attempts N            attempts of a step refused by lock_timeout (55P03),
                                       the first included (default: 1 = no retry)
  --lock-timeout-backoff-ms N          first pause between attempts, doubled each time,
                                       with jitter (default: 0)
  --statement-timeout-ms N             statement_timeout for the run (default: not set)
  --idle-in-transaction-timeout-ms N   (default: not set)
  --schema NAME                        schema checked for INVALID indexes (default: public)
  --invalid-index-schema NAME          one more schema to check (repeatable)
  --ignore-invalid-index SCHEMA.INDEX  an INVALID index that does not refuse (repeatable)
  --cleanup-invalid-indexes            drop INVALID indexes a failed no-transaction step left
  --transaction-per-migration          one transaction per migration
  --phase expand|contract              expand/contract phases (default: phases ignored)
  --allow-out-of-order                 drizzle-orm 1.x: apply a migration older than the last
                                       applied one instead of refusing
  --slow-migration-ms N                warn about steps slower than N ms (default: 60000)

Connection (never on the command line):
  --url-env NAME             env var with the connection URL (default: DATABASE_URL);
                             a URL without password plus PGPASSWORD also works
  --pg-env                   use PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE instead
  --connect-timeout-ms N     keep retrying until N ms (default: 60000)

Common:
  --folder DIR               the drizzle-kit output folder (required)
  --migrations-schema NAME   journal schema (default: drizzle)
  --migrations-table NAME    journal table (default: __drizzle_migrations)
  --project-dir DIR          where drizzle-orm is resolved from (default: current directory)
  --format text|json         result on stdout (default: text); --json is short for --format json
  --json-file PATH           also write the JSON report to PATH
  --log-format text|json     progress lines on stderr (default: text)
  --debug                    stack traces in error output (secrets still removed)
```

`--lock-key` обязателен, как и в библиотеке: при переходе со скрипта деплоя возьмите тот ключ, что был в скрипте, —
тогда запуск CLI и запуск скрипта в одной постепенной выкатке по-прежнему исключают друг друга. В CLI нет (только в
библиотеке): хуков `beforeMigrate`/`afterMigrate`, `runMigrationsForSchemas`, своего `log`.

**Коды выхода** (`EXIT_CODE`, экспортируется):

<!-- exit-codes -->
| Код | Что значит | Изменено ли что-то? |
|---|---|---|
| 0 | готово: применено или применять нечего; план построен; расхождений нет | как в отчёте (`changed`) |
| 1 | внутренняя ошибка (дефект; так же Node.js выходит при падении) | неизвестно |
| 2 | неверный вызов: флаги, окружение (в том числе адрес с `@` после хоста), drizzle-orm нет или другой версии, путь отчёта недоступен для записи или это каталог | нет (к базе не подключались) |
| 3 | не подключились за `--connect-timeout-ms` или постоянная ошибка подключения (пароль неверен или не задан, нет права `CONNECT`, нет базы, TLS) | нет |
| 4 | advisory-лок не получен за `--lock-wait-ms`; повторить позже | нет |
| 5 | отказ до любых изменений: INVALID-индекс, пропущенная или неупорядоченная миграция, раскладка каталога, лок у другой серверной сессии, … | нет |
| 6 | упал шаг; применённые до него шаги и упавший шаг — в отчёте | да, как в отчёте |
| 7 | соединение потеряно во время шага: закоммитился ли он, неизвестно; перед повтором — `pg-migrate plan` | неизвестно |
| 8 | остановлено SIGINT/SIGTERM: остался неначатый шаг, шло ожидание лока или подключения, шёл `plan`/`drift` (только чтение); состояние — в отчёте | как в отчёте |
| 10 | находки: расхождение схемы, `plan --fail-if-pending` с неприменёнными миграциями, `plan --fail-if-edited` с изменёнными | нет |
| 11 | расхождение не удалось определить (снимки не читаются или не воспроизводятся) | нет |

`1` никогда не значит «находки»: при падении Node.js выходит с 1, и проверка, у которой код находок равен коду
падения, не отличит одно от другого. Конвейер может действовать по коду: 3 и 4 — повтор, 5 — нужна правка, откатывать
нечего, 6 — посмотреть, что применено, 7 — `plan` перед повтором, 8 — перезапуск. Коды 1, 2, 3 и 8 общие для всех
команд, а каталог, который не читается (нет миграций, журнал без записей, другая линия drizzle), даёт 5 и для `plan`
и `drift`, как для `migrate`.

**Вывод.** Результат — в stdout (`--format text` или `--format json` / `--json`), строки хода — в stderr
(`--log-format json` для сборщиков журналов: `{"ts","level","tool","msg"}` в строке, каждое сообщение очищается до
сериализации). В режиме JSON документ печатается на любом пути, включая ошибки вызова (`--help` и `--version`
печатают текст); `--json-file PATH` пишет тот же документ атомарно (путь, куда нельзя писать, или каталог — exit 2 до
подключения; если переименование в конце всё же не удалось, об этом говорит stderr, а код выхода остаётся кодом
запуска). Читатель, который рано закрыл канал (`| head -1`), не останавливает прогон и не меняет код выхода. У документа `schemaVersion: 1`, его описывает JSON Schema в пакете
(`@hoshinotatsuya/pg-migrate/schema/report.v1.json`): `outcome`, `exitCode`, `changed` (`null`, когда неизвестно),
`connection` (хост, порт, база, пользователь, из какой переменной — никогда не адрес), `drizzle` (версия, линия, из
проекта или из установки pg-migrate), применённые шаги `applied`, упавший шаг `failedStep` (его миграции,
`failedTag` — какая именно упала, в том числе внутри одной транзакции на несколько миграций, — и оставленные
INVALID-индексы), `signal` и `error` (`reason`, `message`, `sqlState`, `detail`, `hint`). `plan` добавляет
`pending` и `plan` (с `outOfOrder` и `edited`), `drift` — `drift`. В пределах одной `schemaVersion` поля не удаляются и не меняют тип;
незнакомый `outcome` считайте отказом.

**Подключение — только из окружения.** Строка подключения в командной строке видна в списке процессов и в журналах
CI, поэтому она отклоняется (exit 2) и не печатается. `--url-env NAME` называет переменную (по умолчанию
`DATABASE_URL`); `--pg-env` берёт `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE` (`PGHOST` и `PGDATABASE`
обязательны: иначе node-postgres молча подключился бы к localhost). Не заданная или пустая переменная — exit 2
(незаданный секрет GitHub раскрывается в пустую строку), как и значение не вида `postgres://`/`postgresql://` (без
схемы node-postgres читает большую часть пароля как имя базы) или с `@` после хоста (незакодированные `/`, `?` или `#`
в пароле: `postgres://app:5544/xy@db/app` прочитался бы как хост `app` и порт `5544`). Надёжнее всего — адрес без пароля в обычной переменной и
пароль в `PGPASSWORD` из хранилища секретов: тогда адрес, напечатанный любым другим инструментом, ничего не выдаёт. В
задании Kubernetes оба — в `env` из `secretKeyRef`, не в `args`. Всё, что печатает CLI (stdout, stderr, файл отчёта),
проходит один фильтр: он убирает адрес, пароль как есть, закодированный, раскодированный и в JSON-экранировании, значения `password=` в
строке запроса и `PGPASSWORD`; ошибки печатаются по полям, а не как объект, трассировка стека — только с `--debug`.
Заменяется каждое вхождение, в том числе внутри слов собственных сообщений CLI: очень короткий пароль портит текст
там, где совпал (безопасность важнее читаемости).
Неверный пароль, отсутствующая база и отказ TLS не повторяются (сразу exit 3); недоступный хост повторяется до
`--connect-timeout-ms` (по умолчанию 60 с). С `sslmode=require` node-postgres 8 проверяет сертификат как
`verify-full`; его многострочное предупреждение становится одной строкой в stderr.

**drizzle-orm под npx.** Мигратор — drizzle, поэтому CLI работает только с тем drizzle-orm, что у проекта: он находит
копию проекта (от `--project-dir`, по умолчанию текущий каталог) и копию, которую грузит сам pg-migrate, и отказывает
(exit 2, с обеими версиями и путями), если они разные. Установленный в проект, он видит одну и ту же.
`npx @hoshinotatsuya/pg-migrate@<версия>` из кэша npx (pg-migrate в проекте нет) грузит drizzle-orm из кэша и получит
отказ, если у проекта другая версия; там используйте `npx -p drizzle-orm@<ваша версия> -p
@hoshinotatsuya/pg-migrate@<версия> pg-migrate …`, а лучше поставьте его в проект. В монорепозитории запускайте из
пакета, которому принадлежат миграции, или передайте `--project-dir`. Оставляйте `--no-install` (или имя со scope):
голый `npx pg-migrate` в проекте, где этого пакета нет, спросит у реестра пакет без scope `pg-migrate`, а это другой
пакет.

**Сигналы.** В `migrate` первый SIGINT/SIGTERM сразу прекращает ожидание лока или даёт идущему шагу закончиться и не
начинает следующий (exit 8, применённые шаги — в отчёте); сигнал во время последнего шага останавливать нечего:
exit 0, а `signal` есть в отчёте. Второй завершает сессию со второго соединения (`pg_terminate_backend`, ожидание
конца серверного процесса до 5 с) и потом закрывает сокет: сервер откатывает идущую транзакцию и отпускает лок до
выхода CLI, и повтор не получает exit 4 (одно закрытие сокета ничего не останавливает: сервер заметит обрыв только
при следующей записи, после конца запроса). Прерванный `CREATE INDEX CONCURRENTLY` оставляет INVALID-индекс, на
котором следующий запуск откажет с командой исправления (exit 7). Если второе соединение не удалось, stderr говорит,
что запрос, возможно, ещё идёт. `plan` и `drift` только читают: первый сигнал останавливает их сразу (exit 8).

**GitHub Actions.** Шаг деплоя (отчёт сохраняется артефактом и тогда, когда шаг упал):

<!-- example: examples/ci/github-actions-deploy.yml -->
```yaml
# The deploy step: pg-migrate is a devDependency (pinned by the lockfile), so npx runs the installed copy and
# never downloads. The URL has no password; the password comes from a secret in PGPASSWORD.
- uses: actions/setup-node@v4
  with: { node-version: 24 }
- run: npm ci
- name: Migrate database
  run: >-
    npx --no-install pg-migrate migrate
    --folder ./drizzle
    --lock-key myapp:schema-migrations
    --json-file pg-migrate-report.json
  env:
    DATABASE_URL: ${{ vars.DATABASE_URL_NO_PASSWORD }} # postgres://app_migrator@db.example:5432/app?sslmode=verify-full
    PGPASSWORD: ${{ secrets.MIGRATOR_PASSWORD }}
- uses: actions/upload-artifact@v4
  if: always()
  with: { name: pg-migrate-report, path: pg-migrate-report.json }
```

Проверка pull request на чистой базе:

<!-- example: examples/ci/github-actions-pull-request.yml -->
```yaml
# A pull-request check: the migrations apply to a fresh database, the schema matches the drizzle-kit snapshots,
# and a second plan has nothing pending.
jobs:
  migrations:
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:17
        env: { POSTGRES_PASSWORD: ci-only }
        ports: ['5432:5432']
        options: >-
          --health-cmd "pg_isready -U postgres" --health-interval 2s --health-timeout 2s --health-retries 30
    env:
      DATABASE_URL: postgres://postgres@localhost:5432/postgres
      PGPASSWORD: ci-only
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 24 }
      - run: npm ci
      - run: npx --no-install pg-migrate migrate --folder ./drizzle --lock-key myapp:schema-migrations
      - run: npx --no-install pg-migrate drift --folder ./drizzle
      - run: npx --no-install pg-migrate plan --folder ./drizzle --fail-if-pending
```

В POSIX-оболочке код читайте через `|| code=$?` (так и `set -e` не завершит скрипт; внутри `if ! npx …; then`
переменная `$?` — код выражения `!`, то есть всегда 0):

<!-- shell: exit-code -->
```sh
set -e
code=0
npx --no-install pg-migrate migrate --folder ./drizzle --lock-key myapp:schema-migrations || code=$?
echo "pg-migrate exit code: $code"
```

В PowerShell — `$LASTEXITCODE`; в cmd.exe — `%errorlevel%`, и там присваивание берите в кавычки целиком
(`set "DATABASE_URL=postgres://app@db:5432/app?sslmode=verify-full"`), иначе `&` в строке запроса оборвёт команду.
Проверено на Linux и macOS, в плоском `node_modules` и в установке pnpm; оболочки Windows и сигналы там, а также Yarn
PnP не проверялись.

## Быстрый старт

<!-- код ниже — examples/quick-start.ts: проходит typecheck и исполняется на Postgres в наборе тестов -->
<!-- example: examples/quick-start.ts -->
```ts
import { connectWithRetry, type MigrationReport, runMigrations } from '@hoshinotatsuya/pg-migrate';

/**
 * A deploy step (init container, release job): wait for the database, apply pending drizzle-kit
 * migrations under an advisory lock, close the connection. Connect directly to Postgres or through a
 * pooler in SESSION mode — the lock and lock_timeout are session-level.
 */
export async function migrate(
  connectionString: string,
  migrationsFolder: string, // the drizzle-kit output folder (0.x: meta/_journal.json, 1.x: one folder per migration)
  log: (line: string) => void = console.log,
  signal?: AbortSignal, // e.g. aborted on SIGTERM
): Promise<MigrationReport> {
  const client = await connectWithRetry({ connectionString }, 60_000, 2_000, log, signal ? { signal } : {});
  try {
    const report = await runMigrations(client, {
      lockKey: 'billing:schema-migrations', // one key per application sharing the database
      migrationsFolder,
      log,
      lockTimeoutMs: 5_000, // set after the lock and the check that this session holds it
      ...(signal ? { signal } : {}),
    });
    log(`migrations applied: ${report.steps.length} step(s) in ${report.durationMs} ms`);
    return report;
  } finally {
    await client.end();
  }
}
```

Зовите это из шага деплоя, который идёт до старта новой версии (init-контейнер или job Kubernetes, release-фаза,
шаг CI). Подключение — **напрямую к Postgres** или через пулер в **session mode**: advisory-лок и `lock_timeout`
сессионные, а в transaction mode операторы одного прогона могут попасть на разные серверные соединения. Сразу после
взятия лока пакет один раз проверяет, что лок держит его собственная серверная сессия, и иначе отказывает, называя
сессию, на которой лок остался. Пулер в transaction mode эта проверка ловит, только если проба попала на другое
серверное соединение; PgBouncer отдаёт соединения в порядке LIFO, поэтому одинокий мигратор часто получает то же
самое, проверка проходит, а следующий оператор под нагрузкой уезжает на другое. За таким пулером результат не
определён: не направляйте мигратор через него. RDS Proxy закрепляет клиента за серверным соединением, как только
видит `pg_try_advisory_lock` или `set_config` ([условия закрепления](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-proxy-pinning.html)),
так что мигратор через него работает, только без мультиплексирования для этого соединения.

Само приложение может оставаться на любом драйвере (postgres.js, `neon-http`, …): `pg` и прямая строка подключения
нужны только шагу деплоя. В Neon это строка подключения без `-pooler` в имени хоста (пулерная — это PgBouncer в
transaction mode); в Supabase — прямое подключение или session mode общего пулера (порт 5432, а не transaction mode
на 6543).

Перед переходом с мигратора без этих проверок один раз поищите INVALID-индексы — первый деплой на них откажет. Три
INVALID-состояния — не упавшая сборка: индекс, который прямо сейчас строит другая сессия (`being_built`; отказа не
вызывает; сборку чужой роли видно только с `pg_read_all_stats`), индекс секционированной таблицы, созданный `ON ONLY`
(`partitioned`; становится валидным, когда у каждой секции есть присоединённый индекс, `ALTER INDEX … ATTACH
PARTITION`; вызывает отказ с этими командами, если не указан в `ignoreInvalidIndexes` и не создан миграцией, которая остановилась на полпути и
ещё присоединит секции), и остаток упавшего
`REINDEX CONCURRENTLY` (`reindex_leftover`; строка в логе с его `DROP`):

```sql
SELECT i.indexrelid::regclass AS index, c.relkind = 'I' AS partitioned,
       EXISTS (SELECT 1 FROM pg_stat_progress_create_index p
                WHERE p.datid = (SELECT oid FROM pg_database WHERE datname = current_database())
                  AND p.index_relid = i.indexrelid) AS being_built,
       c.relname ~ '_cc(new|old)[0-9]*$' AS reindex_leftover
  FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
 WHERE NOT i.indisvalid;
```

## API

### `runMigrations(client, options)` → `Promise<MigrationReport>`

Порядок внутри: каталог читается так, как его читает установленный drizzle-orm (раскладка другой линии — отказ до
любого запроса) → advisory-лок (`pg_try_advisory_lock` в цикле, потолок `lockWaitMs`) → проверка, что его держит
эта сессия → `lock_timeout` → отказ на
INVALID-индексах и на миграциях, которые drizzle пропустил бы (0.45) или применил не по порядку (1.x) → на 1.x
обновление на месте таблицы миграций 0.45 → `beforeMigrate` → снова проверка порядка → миграции → проверка INVALID
после применения →
`afterMigrate` → в `finally`: откат транзакции, оставленной хуком, `RESET` параметров сессии, снятие лока (каждый шаг
уборки пробуется, даже если предыдущий упал, и отказ уборки никогда не подменяет исходную ошибку). Отчёт: `steps`
(`{ tags, kind, durationMs, rows?, batches? }`), `deferred` (contract-миграции, отложенные в фазе `expand`),
`durationMs`.

`client` — подключённый `pg.Client` (не пул: одна сессия на весь прогон). Опции (`MigrateOptions`; умолчания —
`MIGRATE_DEFAULTS`):

| Опция | По умолчанию | Что делает |
|---|---|---|
| `lockKey` | обязательна | ключ advisory-лока, например `'<приложение>:schema-migrations'`; свой у каждого приложения одной базы. Пустой или с пробелами по краям — отказ |
| `migrationsFolder` | обязательна | каталог drizzle-kit: раскладка 0.x с drizzle-orm 0.45, раскладка 1.x с drizzle-orm 1.x ([Требования](#требования)) |
| `log` | обязательна | `(line) => void` — ход, ожидания, предупреждения |
| `lockTimeoutMs` | 5 000 | `lock_timeout` операторов миграций, ставится после лока. Postgres применяет его к каждому взятию блокировки отдельно: оператор, который блокирует две таблицы, может держать очередь дважды. Держите его больше `deadlock_timeout` (по умолчанию 1 с): только через это время Postgres отменяет автовакуум, занявший таблицу, и более короткий `lock_timeout` сдаётся раньше |
| `lockWaitMs` | 900 000 (15 мин) | потолок ожидания advisory-лока; дальше — отказ с держателем |
| `lockPollMs` | 2 000 | интервал опроса лока (`> 0`, ≤ 2³¹−1) |
| `lockKeyHash` | `'hashtext'` | `LOCK_KEY_HASH.hashtext` (32 бита) или `.int8` (первые 64 бита md5). Смена — смена лока: переключать, когда старых миграторов не осталось |
| `migrationsSchema`, `migrationsTable` | `drizzle`, `__drizzle_migrations` | таблица миграций drizzle. Таблица по умолчанию общая у всех приложений базы, не задавших свою: drizzle 0.45 применяет только миграции новее её последней строки, а drizzle 1.x отказывается обновлять её, пока в ней строки другого приложения. Каждому приложению — своя |
| `schema` | `public` | схема проверки INVALID-индексов (журнал она НЕ переносит). Проверяются также `migrationsSchema` и каждая схема, которую создают (`CREATE SCHEMA`) или в которую переименовывают миграции каталога |
| `invalidIndexSchemas` | — | ещё схемы для проверки INVALID-индексов (схема, которой пользуется приложение, но которую не создаёт ни одна миграция каталога) |
| `ignoreInvalidIndexes` | — | INVALID-индексы, которые не вызывают отказ, в виде `schema.index` (без кавычек): секционированный индекс, созданный `ON ONLY`, пока к нему присоединяют секции, или индекс, который чинят руками. Каждый получает строку в логе на каждом прогоне; не указывайте индекс, который строит миграция из каталога |
| `beforeMigrate`, `afterMigrate` | — | `(client) => Promise<void>` под локом, до/после миграций (пометка базовой миграции, проверка каталога). Хук, оставивший открытую или прерванную транзакцию, — отказ |
| `signal` | — | прерывает ожидание лока и не даёт начать миграции; идущую миграцию drizzle не прерывает (закройте соединение — сервер её откатит) |
| `statementTimeoutMs`, `idleInTransactionTimeoutMs` | не ставятся | потолки сессии на прогон, сбрасываются после |
| `lockTimeoutRetry` | выключен | `{ attempts, backoffMs }`: повтор шагов, отказавших по `lock_timeout` (55P03); пауза `backoffMs × 2^(попытка−1)` с разбросом |
| `noTransactionLockTimeoutMs` | 600 000 (10 мин) | `lock_timeout` шагов вне транзакции (`CREATE INDEX CONCURRENTLY` ждёт каждого старого писателя и снимка) |
| `cleanupInvalidIndexes` | `false` | убирать INVALID-индексы, созданные упавшим шагом вне транзакции, чтобы повтор построил их заново |
| `transactionPerMigration` | `false` | своя транзакция на миграцию вместо одной на все ожидающие. По умолчанию, как и в drizzle до 1.0.0-rc.6 включительно, идущие подряд ожидающие миграции в транзакции идут одной транзакцией, и `ACCESS EXCLUSIVE`, взятый первой, держится до коммита последней; с `true` — до коммита своей миграции |
| `phase` | — | `MIGRATION_PHASE.expand` / `.contract` (ниже) |
| `slowMigrationMs` | 60 000 | шаг дольше — строка-предупреждение |
| `allowOutOfOrder` | `false` | только drizzle-orm 1.x: применить ожидающие миграции старше последней применённой (ветка, влитая после более новой) в порядке каталога со строкой в логе, а не отказать. На 0.45 не действует: там такая миграция — всегда отказ. Другой выход, новая метка времени или имя папки, делает её новой миграцией: база, где она уже применена (у разработчика, на стенде), выполнит её ещё раз |

<!-- example: examples/deploy-options.ts -->
```ts
import {
  LOCK_KEY_HASH,
  MIGRATION_OUTCOME,
  MIGRATION_PHASE,
  type MigrationPhase,
  MigrationRunError,
  runMigrations,
} from '@hoshinotatsuya/pg-migrate';
import type { Client } from 'pg';

export async function migratePhase(client: Client, migrationsFolder: string, phase: MigrationPhase) {
  try {
    return await runMigrations(client, {
      lockKey: 'billing:schema-migrations',
      lockKeyHash: LOCK_KEY_HASH.int8, // 64-bit lock key (default: 32-bit hashtext)
      migrationsFolder,
      migrationsSchema: 'billing_meta', // own journal instead of the shared drizzle.__drizzle_migrations
      log: console.log,
      phase, // 'expand' before the new code is rolled out, 'contract' after it
      transactionPerMigration: true, // a late migration's failure does not roll back earlier ones
      lockTimeoutRetry: { attempts: 5, backoffMs: 200 }, // retry steps refused by lock_timeout (55P03)
      cleanupInvalidIndexes: true, // drop INVALID indexes left by a failed CONCURRENTLY step, then retry
      statementTimeoutMs: 10 * 60_000,
      idleInTransactionTimeoutMs: 60_000,
      beforeMigrate: async (c) => {
        // Runs under the lock, in the same session, before any migration (e.g. adopting a baseline).
        await c.query('SELECT 1');
      },
    });
  } catch (error) {
    if (error instanceof MigrationRunError) {
      // error.outcome — MIGRATION_OUTCOME (refused, lock-wait-exceeded, failed, unknown, interrupted,
      // connection-lost), error.reason — REFUSAL_REASON of a refusal, error.applied — the steps this run applied
      // before it stopped, error.failedStep and error.leftInvalidIndexes — the step that failed and what it left.
      if (error.outcome === MIGRATION_OUTCOME.unknown) {
        console.log(`check what is recorded before retrying: ${error.failedStep?.tags.join(', ')}`);
      }
    }
    throw error;
  }
}

export const isExpand = (phase: MigrationPhase): boolean => phase === MIGRATION_PHASE.expand;
```

### Заголовки файлов миграций

Строки `-- pg-migrate:` подряд с первой строки файла миграции (`NNNN_name.sql` у drizzle-kit 0.x, `migration.sql`
у drizzle-kit 1.x; `MIGRATION_DIRECTIVE`). Незнакомая директива или
параметр — отказ с именем файла: опечатка не должна молча выполнить бэкфилл одним `UPDATE`.

```sql
-- pg-migrate:no-transaction
CREATE INDEX CONCURRENTLY IF NOT EXISTS items_status_idx ON items (status)
```

Выполняется вне транзакции, оператор за оператором (один оператор на блок `--> statement-breakpoint`), затем
миграция записывается в таблицу миграций drizzle той строкой, которую записал бы drizzle. Каждый оператор обязан быть повторяемым (`IF NOT EXISTS`): отказ оставляет
сделанные операторы без записи в журнале, и следующий деплой выполнит файл снова. Индекс, оставшийся INVALID,
отвергается до следующего прогона и никогда не записывается применённым.

```sql
-- drizzle:no-transaction
ALTER TABLE items ADD COLUMN status_code integer
--> statement-breakpoint
CREATE INDEX CONCURRENTLY items_status_code_idx ON items (status_code)
```

Собственная строка drizzle (drizzle-orm 1.0.0-rc.7 и новее, её пишет drizzle-kit) значит здесь то же самое, на любом
поддерживаемом drizzle-orm. Как и в drizzle, она действует только первой строкой файла; за ней может идти
`-- pg-migrate:phase=…`. На drizzle-orm 1.x, если в таблице миграций есть колонка drizzle `applied_statements`,
каждый сделанный оператор записывается, и следующий прогон продолжает после него, так что повторяемость операторов не
нужна (исключение — соединение, оборвавшееся между оператором и записью о нём, [Требования](#требования)). `SET` — тоже
сделанный оператор: следующий прогон идёт в другой сессии и его не повторит, поэтому пишите схему в именах, а не
`SET search_path`. На drizzle-orm 0.45 и в таблице без этой колонки (1.0 до rc.6 включительно) сбой не оставляет строки, и файл выполняется с начала, как с
`-- pg-migrate:no-transaction`.

`IF NOT EXISTS` сравнивает только имена. Когда Postgres пропускает `CREATE INDEX … IF NOT EXISTS`, потому что имя
занято (NOTICE 42P07), шаг записывается, только если это отношение — валидный индекс той же таблицы с тем
определением, которое описывает оператор, в какой бы схеме он ни лежал; иначе шаг отвергается и не записывается.
Индекс с тем же определением, построенный руками до деплоя, проходит. Определения сравниваются так, как их печатает
`pg_get_indexdef`: определение оператора строится на пустой временной копии таблицы (`CREATE TEMP TABLE … (LIKE …)`)
в транзакции, которая откатывается, поэтому роли нужна привилегия `TEMP`, а оператор, который так построить или
прочитать нельзя (комментарий внутри `CREATE … INDEX … ON таблица`), отвергается, а не пропускается.

```sql
-- pg-migrate:no-transaction
CREATE INDEX CONCURRENTLY IF NOT EXISTS items_status_todo_idx ON items (id) WHERE status IS NULL
```

```sql
-- pg-migrate:batched batch=5000 pause=20 max=1000
UPDATE items SET status = 'new' WHERE id IN (SELECT id FROM items WHERE status IS NULL ORDER BY id LIMIT $1)
```

Каждый оператор повторяется в автокоммите, пока не затронет ноль строк; `$1` — размер порции (по умолчанию 1 000,
пауза 50 мс). Блокировки строк держатся одну порцию; отказ или отмена оставляют сделанные порции, следующий запуск
продолжает с места, если оператор выбирает только необработанные строки. С `no-transaction` не сочетается.

Двух вещей цикл не видит. Во-первых, оператор ищет следующую порцию на каждом прогоне: без индекса по ещё не
обработанным строкам (частичный индекс выше, построенный более ранней миграцией) каждый прогон проходит мимо всех уже
обработанных строк, и каждая следующая порция медленнее предыдущей. Во-вторых, «пока не ноль строк» не закончится
никогда, если приложение продолжает писать строки, которые выбирает оператор (новые строки с той же колонкой в NULL):
сначала дайте новым строкам значение (DEFAULT или приложение), а `max=N` ограничивает число прогонов каждого
оператора, включая последний пустой. Оператор, который на N-м прогоне ещё меняет строки, роняет шаг, сделанные порции
остаются. Поскольку пустой прогон тоже считается, `max=N` покрывает не больше (N − 1) × batch строк:
`batch=5000 max=1000` хватает на 4 995 000 строк, а не на 5 000 000. `statementTimeoutMs` ограничивает каждый прогон.

```sql
-- pg-migrate:phase=contract
ALTER TABLE items DROP COLUMN legacy_status
```

С `phase: 'expand'` (до выкатки кода) применяется всё до первой ожидающей contract-миграции, остальное
откладывается (`report.deferred`); с `phase: 'contract'` (после выкатки) — отказ, если перед ней есть
неприменённые. Без `phase` фазы не учитываются.

### `planMigrations(client, options)` и `formatMigrationPlan(plan)`

План без применения для `deploy --plan`: шаги (в транзакции / вне / порциями), операторы и блокировка каждого
(`classifyStatementLock`: `CREATE INDEX` — SHARE, останавливает запись; `CONCURRENTLY` — SHARE UPDATE EXCLUSIVE;
`ALTER TABLE` — ACCESS EXCLUSIVE; новая таблица с внешним ключом — SHARE ROW EXCLUSIVE на таблице, на которую он
ссылается, останавливает запись в неё; `PARTITION OF` — ACCESS EXCLUSIVE на родительской таблице; новый объект, который
так на таблицы не ссылается, — «no blocking lock»; незнакомое — «not classified», а не «безопасно»), отложенные
contract-миграции и, на drizzle-orm 1.x, `outOfOrder`: ожидающие миграции старше последней применённой, на которых
`runMigrations` без `allowOutOfOrder` отказывает, и `edited`: миграции, которые журнал считает применёнными, а текст их
файла с тех пор изменился (или каталог чужого приложения с теми же отметками времени) — drizzle их не повторяет, база
соответствует старому тексту, `runMigrations` только пишет о них строку, а `pg-migrate plan --fail-if-edited` на них
падает. У миграции, остановившейся на полпути, есть `appliedStatements` — сколько её операторов применено, а
`statements` перечисляет оставшиеся. Только чтение таблицы миграций (таблица 0.45 под 1.x читается так,
как её назвало бы обновление), без лока. `formatMigrationPlan` печатает оператор без строк заголовка и комментариев
перед ним: заголовок виден как вид шага. Для трёх миграций — таблица, индекс с `-- pg-migrate:no-transaction` и
бэкфилл с `-- pg-migrate:batched batch=5000 pause=20` (вывод `src/statement-lock.db.spec.ts`, drizzle-orm 0.45,
Postgres 17.11, 2026-12-07):

```text
step 1 (transaction): 0000_notes
  0000_notes: CREATE TABLE notes (id serial PRIMARY KEY, status text) — no blocking lock: a new object; existing tables are at most read (ACCESS SHARE, which waits only behind ACCESS EXCLUSIVE)
step 2 (no-transaction): 0001_notes_status_idx
  0001_notes_status_idx: CREATE INDEX CONCURRENTLY IF NOT EXISTS notes_status_idx ON notes (status) — SHARE UPDATE EXCLUSIVE: builds the index without stopping writes; outside a transaction
step 3 (batched): 0002_notes_status_backfill
  0002_notes_status_backfill: UPDATE notes SET status = 'new' WHERE id IN (SELECT id FROM notes WHERE status IS NULL LIMIT $1) — ROW EXCLUSIVE: row locks are held until the end of the transaction: backfill in batches (batched)
```

### `detectSchemaDrift(client, { migrationsFolder, schema?, ignoreTables?, migrationsSchema?, migrationsTable? })`

Живая база против снимка drizzle-kit (`meta/<idx>_snapshot.json`) последней ПРИМЕНЁННОЙ миграции каталога (на
каталоге 1.x — против схемы, восстановленной из снимков применённых миграций, [как](#требования)):
недостающие и лишние таблицы, колонки, индексы и ограничения; тип колонки (после нормализации синонимов), NOT NULL,
наличие DEFAULT, уникальность индекса, INVALID-индексы. Возвращает `SchemaDrift[]` (`{ kind, object, expected?,
actual? }`). Пределы: DEFAULT сравнивается наличием, а не выражением (вычисляемая колонка считается имеющей
DEFAULT — так её показывает каталог); ограничения — по именам (первичный ключ — по колонкам), не по определению;
таблица журнала не в счёт.

<!-- example: examples/plan-and-drift.ts -->
```ts
import { detectSchemaDrift, formatMigrationPlan, planMigrations } from '@hoshinotatsuya/pg-migrate';
import type { Client } from 'pg';

/** `deploy --plan`: what would run and which locks each statement takes. Reads the journal only. */
export async function printPlan(client: Client, migrationsFolder: string): Promise<void> {
  const plan = await planMigrations(client, { migrationsFolder, phase: 'expand' });
  for (const line of formatMigrationPlan(plan)) {
    console.log(line);
  }
  for (const step of plan.steps) {
    for (const migration of step.migrations) {
      if (migration.statements.some((statement) => statement.lock.blocksWrites)) {
        console.warn(`${migration.tag} blocks writes while it runs`);
      }
    }
  }
}

/** After deploy: the live database against the drizzle-kit snapshot of the last applied migration. */
export async function assertNoDrift(client: Client, migrationsFolder: string): Promise<void> {
  const drift = await detectSchemaDrift(client, { migrationsFolder });
  if (drift.length > 0) {
    throw new Error(drift.map((item) => `${item.kind} ${item.object}`).join('\n'));
  }
}
```

### `runMigrationsForSchemas(client, { schemas, continueOnError?, ...MigrateOptions })`

Те же миграции в каждой схеме (схема на арендатора): журнал — в ней же, `search_path` — она на время её миграций.
Возвращает `SchemaRunReport[]` (`applied` / `failed` / `not-started`); отказ — `MultiSchemaMigrationError` со всеми
отчётами. Без `continueOnError` обход останавливается на первом отказе; `signal` останавливает его всегда. Схема,
которую одновременно создаёт другой мигратор, — не отказ.

<!-- example: examples/schema-per-tenant.ts -->
```ts
import { MultiSchemaMigrationError, runMigrationsForSchemas } from '@hoshinotatsuya/pg-migrate';
import type { Client } from 'pg';

/** The same migrations in every tenant schema; each schema keeps its own journal. */
export async function migrateTenants(client: Client, migrationsFolder: string, tenants: readonly string[]) {
  try {
    const reports = await runMigrationsForSchemas(client, {
      schemas: tenants.map((tenant) => `tenant_${tenant}`),
      lockKey: 'billing:tenant-migrations',
      migrationsFolder,
      log: console.log,
      continueOnError: true, // try every schema, then report all failures at once
    });
    return reports.map((report) => `${report.schema}: ${report.status}`);
  } catch (error) {
    if (error instanceof MultiSchemaMigrationError) {
      // error.reports: { schema, status: 'applied' | 'failed' | 'not-started', report?, error? }[]
    }
    throw error;
  }
}
```

### `connectWithRetry(config, deadlineMs, intervalMs, log, { signal?, retryable? })` → `Promise<pg.Client>`

Подключение с повторами до `deadlineMs` (база может ещё подниматься). Каждая попытка ограничена остатком времени
(хост, молча роняющий пакеты, иначе держал бы одну попытку до таймаута TCP ОС), попытка при остатке меньше
`MIGRATE_DEFAULTS.MIN_CONNECT_ATTEMPT_MS` (1 с) не начинается, `signal` прерывает и паузу, и идущую попытку.
`retryable(error)`, вернувший false, останавливает сразу (неверный пароль через минуту вернее не станет; по умолчанию
повторяется всё); выброшенная ошибка хранит последнюю ошибку драйвера в `cause`, и её `code` отличает закрытый порт от
неверного входа. У
возвращённого клиента стоит обработчик `'error'`: разрыв сервером пишется в журнал, а не роняет процесс.

### Строительные блоки

`refuseInvalidIndexes(client, log, schema?, ignore?)`, `refuseSkippedMigrations(client, log, migrationsFolder, journal,
{ allowOutOfOrder? })` (пропуск на 0.45, нарушение порядка на 1.x),
`migrationFailure(error, lockTimeoutMs?)` (читаемая ошибка: сообщение, detail, hint Postgres, упавшая миграция и вид
шага, а на 55P03 — безопасен ли повтор и запрос, который покажет открытые транзакции мигрируемой базы, способные
держать блокировку, кроме сессии самого запроса), `classifyStatementLock(statement)`.

### Ошибки, константы и типы

Тексты ошибок на английском; сверяйте класс и поля, а не текст.

| Класс | Когда | Поля |
|---|---|---|
| `MigrationRunError` | любой отказ `runMigrations`; отказы проверок `planMigrations` и `detectSchemaDrift` | `outcome` (`MIGRATION_OUTCOME`: `refused`, `lock-wait-exceeded`, `failed`, `unknown`, `interrupted`, `connection-lost`), `reason` (`REFUSAL_REASON` отказа или `null`), `applied` (шаги этого запуска, завершённые до отказа), `journalUpgraded`, `failedStep` (`tags`, `kind`, `failedTag`), `leftInvalidIndexes`, `lostConnection`, `cause` (исходная ошибка: `MigrationStepError` шага, ошибка драйвера, причина сигнала) |
| `MigrationStepError` | `cause` у `MigrationRunError`, когда упал шаг (в транзакции, вне её или порционный) | `tags`, `kind` (`STEP_KIND`), `failedTag`, `leftInvalidIndexes`, `continues` (следующий прогон продолжит после записанных операторов), `recordSql` (последний оператор применён, но не записан: команда, которая его запишет), `endsTransaction` (в файле шага есть свой `COMMIT`), `cause` |
| `MultiSchemaMigrationError` | упала одна или несколько схем `runMigrationsForSchemas` | `reports` (`error` каждой упавшей схемы — `MigrationRunError`) |

Исход определяет этап, на котором был запуск, а не текст: отказ до первого шага — `refused` (из каталога ничего не
применено), та же проверка после шага — `failed` с перечнем шагов, потеря соединения во время шага — `unknown` (шаг
мог закоммититься, а мог и нет). `REFUSAL_REASON`: `options`, `folder`, `invalid-index`, `skipped`, `out-of-order`,
`journal-rows`, `partially-applied`, `lock-held-elsewhere`, `hook-transaction`, `phase`, `snapshot`, `nothing-applied` (`folder` — это и
каталог без миграций, и журнал 0.x без записей: «применять нечего» из чужого каталога читалось бы как успех). Текст
ошибки — тот же, что был всегда; если до отказа запуск успел применить шаги, он начинается с `Migration failed;
applied by this run before it and kept: …` вместо `Migrations not applied: …`.

Константы (заморожены глубоко): `MIGRATE_DEFAULTS`, `LOCK_KEY_HASH`, `MIGRATION_DIRECTIVE`, `MIGRATION_OUTCOME`,
`MIGRATION_PHASE`, `NO_TRANSACTION_MARKER`, `POSTGRES_ERROR_CODE`, `POSTGRES_LIMIT`, `REFUSAL_REASON`, `STEP_KIND`,
`TIMER_LIMIT`, `EXIT_CODE` (коды выхода CLI). Типы: `MigrateOptions`, `MigrationReport`, `StepReport`, `StepKind`,
`MigrationPhase`, `MigrationPlan`, `PlanOptions`, `StatementLock`, `SchemaDrift`, `DriftOptions`, `MultiSchemaOptions`,
`SchemaRunReport`, `InvalidIndex`, `LockKeyHash`, `MigrationOutcome`, `RefusalReason`, `FailedStep`.

## Гарантии и пределы

Гарантируется:

- миграции по одному `lockKey` в каждый момент выполняет не больше одного мигратора — при прямом подключении или
  через пулер в session mode (за пулером в transaction mode результат не определён, см. [Быстрый старт](#быстрый-старт));
- ничего не меняется при INVALID-индексах в проверяемых схемах (кроме того, что прямо сейчас строится, указанных в
  `ignoreInvalidIndexes` и индекса `ON ONLY` миграции, остановившейся на полпути), при миграции, которую drizzle
  пропустил бы (0.45) или применил не по порядку (1.x, без `allowOutOfOrder`), при миграции, которая остановилась на
  полпути и не может быть продолжена (`partially-applied`), при каталоге, не совпадающем с установленным drizzle-orm, или при неверных
  заголовках;
- миграция записывается применённой только после успеха её операторов и без оставленного INVALID-индекса, а
  `CREATE INDEX … IF NOT EXISTS`, пропущенный Postgres, нашёл валидный индекс с определением оператора;
- лок и параметры сессии снимаются на любом выходе; наружу — исходный отказ.

Пределы:

- мигратору нужна одна сессия: пулеры в transaction mode (PgBouncer или Odyssey в transaction mode, Supavisor на его
  порту transaction mode) не годятся; RDS Proxy закрепляет сессию, так что лок должен держаться и там (по документации AWS, не проверялось);
- `lock_timeout` ограничивает ожидание каждой блокировки, а не то, сколько взятая блокировка держится, и действует на
  каждое взятие отдельно; для этого есть `statementTimeoutMs` и `transactionPerMigration`;
- проверка INVALID-индексов перед прогоном смотрит `schema`, `migrationsSchema`, схемы, которые создаёт каталог, и
  `invalidIndexSchemas`, а не всю базу. Любой INVALID-индекс там останавливает каждый деплой, хотфиксы тоже, пока
  его не пересоберут или не внесут в `ignoreInvalidIndexes`, в том числе оставленный чужой упавшей сборкой в общей
  схеме. Для уникального индекса отказ объясняет 42P10, для неуникального — потерянные планы;
- проверка INVALID-индексов узнаёт о сборках из `pg_stat_progress_create_index`: роль без `pg_read_all_stats` не
  видит сборку чужой роли, и такой индекс вызывает отказ (в тексте отказа названы сессии, которых она не видит);
- идущую миграцию drizzle `signal` не прерывает — закройте соединение, и сервер её откатит;
- шаги вне транзакции и порционные не атомарны: пишите их повторяемыми (исключение — файл
  `-- drizzle:no-transaction` с drizzle-orm 1.0.0-rc.7 и новее: он продолжается с места остановки);
- сверка схемы сравнивает наличие DEFAULT (не выражение) и ограничения по именам; на каталогах drizzle-kit 1.x
  читает только снимки версии 10 (их пишет drizzle-kit 1.0.0-rc.6). drizzle-kit rc.7 переводит папку на формат 11, и на такой папке
  `drift` отказывает, называя версию; `migrate` и `plan` снимков не читают;
- поддержка drizzle-orm 1.x проверена на 1.0.0-rc.6, релиз-кандидате; rc.7 — только по исходникам, пока он не
  опубликован;
- пакет молодой: публичный с ноября 2026 года, до 1.0 (минорный релиз может ломать API, см. журнал изменений), один
  мейнтейнер. Закрепляйте версию;
- ключи `hashtext` — 32 бита: на базе, которую делят много приложений, лучше `lockKeyHash: 'int8'`;
- CLI проверен на Linux и macOS, в плоском `node_modules` и в установке pnpm; оболочки Windows и сигналы там, а также
  Yarn PnP не проверялись. drizzle-orm и `pg` ему всё равно нужны: мигратор — drizzle.

## Поведение при отказе

Закрыт по умолчанию и, где возможно, до любых изменений: незнакомая директива заголовка, нецифровой параметр, пустой
ключ лока, неверные опции времени, INVALID-индекс (кроме того, что прямо сейчас строится, указанных в
`ignoreInvalidIndexes` и индекса `ON ONLY` миграции, остановившейся на полпути), миграция, которая остановилась на полпути
и не может быть продолжена, `CREATE INDEX … IF NOT EXISTS`, пропущенный на отношении, которое не является описанным
в нём валидным индексом, пропущенная или неупорядоченная миграция, раскладка каталога, не
совпадающая с установленным drizzle-orm (или обе раскладки, или ни одной), строка таблицы миграций, которой не
соответствует ни одна миграция каталога, лок у чужой сессии, хук, оставивший транзакцию, — каждое это отказ с
причиной, а не предупреждение. Незнакомый оператор классификация
блокировок называет «not classified», а не «безопасно».

## Тесты и разработка

```sh
pnpm install
pnpm test        # starts postgres:17 in docker, runs the suite in groups: against drizzle-orm 0.45, then 1.x
pnpm typecheck   # sources against both drizzle lines, and examples/
pnpm lint
pnpm build
pnpm test:consumers  # the packed package in throwaway CommonJS/ESM projects with drizzle-orm 0.45 and 1.0
sh repro/run.sh      # the deploy failures, before and after (repro/README.md)
```

`pnpm test` нужен Docker (`scripts/with-postgres.sh`; задан `PG_TEST_URL` с адресом суперпользователя — docker не
нужен; `PG_TEST_IMAGE` — другой образ). Jest идёт через `jest-groups`: группы не больше 300 тестов, не больше двух
воркеров, строго одна за другой; пропущенные тесты — отказ. `pnpm test` — два прогона: `test:drizzle-0.45`
(`jest.config.js`, корневой drizzle-orm 0.45) и `test:drizzle-1` (`jest.drizzle-1.config.js`, drizzle-orm 1.x из
пакета рабочего пространства `test-deps/drizzle-1`, каталоги в раскладке drizzle-kit 1.x). Спеки только одной линии —
`*.journal.*.spec.ts` (0.45) и `*.folders.*.spec.ts` (1.x). Каждый тест — в своей базе с синтетическими миграциями в
формате drizzle-kit, а прогон 1.x ещё и с настоящим каталогом drizzle-kit 1.0.0-rc.6 (`test-fixtures/drizzle-kit-1`);
журнал, шаги вне транзакции, лок и уборка проверяются и под ролью владельца базы без суперправ. Восстановление
снимков drizzle-kit 1.x для сверки схемы сравнивается сущность за сущностью с восстановлением самого drizzle-kit
1.0.0-rc.6 на сгенерированном каталоге (`test-fixtures/drizzle-kit-1/evolve`, его пишет `evolve.generate.mjs`).
`test:consumers` ставит собранный пакет в проекты с разными настройками модулей и проводит через его точку входа
настоящую миграцию и сверку схемы, а CLI — через `npx --no-install pg-migrate`. Спеки CLI
(`src/cli/pg-migrate-cli.db.spec.ts`, обе линии) ставят собранный `dist/` в одноразовый проект и запускают его
дочерним процессом против Postgres под ролью, в пароле которой есть зарезервированные символы URL: каждый запуск
проверяет, что пароля нет ни в одном выводе и ни в одном файле отчёта, а каждый документ JSON сверяется со схемой из
пакета.

## Безопасность

Об уязвимостях сообщайте закрыто, как описано в [SECURITY.md](./SECURITY.md); пожалуйста, не открывайте для этого публичный issue.

## Лицензия

[MIT](LICENSE) © 2026 Hoshino Tatsuya

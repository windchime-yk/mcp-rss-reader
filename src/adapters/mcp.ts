/**
 * MCP アダプタ
 *
 * 各ツールは app/reading.ts を呼ぶだけ。
 * 上限のクランプ、before_timestamp の丸め、スター除外はドメインと
 * ユースケースが持つので、ここには書かない。
 * Web アダプタと実装が分かれると、片方だけ直す事故が起きる。
 *
 * zod はここに置く。境界で外から来る値を検証するのが役割で、
 * ドメインの内側には持ち込まない。
 */

import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import * as reading from "../app/reading.ts";
import { Limit } from "../domain/value-object/limit.ts";
import { InvalidValueError } from "../domain/value-object/value-object.ts";
import { readingDeps } from "../infra/container.ts";

function json(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}

function toolError(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}

/**
 * 不正な引数の受け皿。
 *
 * zod は型と必須を見るが、「ULID であること」のような値の規則は
 * ドメインが持っていて例外で知らせてくる。それをエージェントが
 * 自力で直せるツール結果に翻訳する。JSON-RPC の内部エラーとして
 * 素通しすると、何を直せばよいか伝わらない。
 *
 * 想定外の例外は握り潰さず、そのまま上へ投げる。
 */
export function guard<A, R>(handler: (args: A) => Promise<R>) {
  return async (args: A): Promise<R | ReturnType<typeof toolError>> => {
    try {
      return await handler(args);
    } catch (e) {
      if (e instanceof InvalidValueError) {
        return toolError(`${e.kind} の形式が不正です: ${e.reasons.join(" / ")}`);
      }
      throw e;
    }
  };
}

export function createServer(env: Env) {
  const server = new McpServer({ name: "rss-reader", version: "0.1.0" });
  const d = readingDeps(env);

  server.registerTool(
    "list_feeds",
    {
      description:
        "購読しているフィードの一覧を返す。どのフィードがあるか、" +
        "どれが失敗しているかを知りたいときに使う。",
      inputSchema: {},
    },
    async () => json(await reading.listFeeds(d)),
  );

  server.registerTool(
    "get_unread",
    {
      description:
        "未読記事を新しい順に返す。本文は含まれず id とタイトルのみ。" +
        "本文を読むには get_article を使う。スター済みは未読から除外される。",
      inputSchema: {
        feed_id: z.string().optional().describe("特定のフィードに絞る場合に指定"),
        limit: z
          .number()
          .int()
          .optional()
          .describe(`返す件数。既定 ${Limit.DEFAULT}、最大 ${Limit.MAX}`),
      },
    },
    guard(async ({ feed_id, limit }) =>
      json(await reading.listUnread(d, { feedId: feed_id, limit })),
    ),
  );

  server.registerTool(
    "search_articles",
    {
      description:
        "タイトルと本文から記事を検索する。既読・未読を問わず対象になる。" +
        "本文は含まれず id とタイトルのみを返す。",
      inputSchema: {
        query: z.string().min(1).describe("検索語"),
        feed_id: z.string().optional(),
        limit: z.number().int().optional(),
      },
    },
    guard(async ({ query, feed_id, limit }) => {
      const r = await reading.searchArticles(d, { query, feedId: feed_id, limit });
      if (!r.searched) {
        // 空配列を返すと「該当なし」と読まれて諦められる。
        // 検索していないことを明示して、語を指定し直させる
        return toolError("検索語が空です。タイトルと本文から探す語を指定してください。");
      }
      return json(r.page);
    }),
  );

  server.registerTool(
    "get_article",
    {
      description: "記事1件を本文込みで返す。id は get_unread や search_articles が返すもの。",
      inputSchema: { id: z.string().describe("記事の id") },
    },
    guard(async ({ id }) => {
      const r = await reading.getArticle(d, id);
      if (!r.found) return toolError(`記事が見つかりません: ${id}`);
      if (!r.bodyAvailable) {
        return json({
          ...r.article,
          note: "このフィードは本文を配信していません。url から元サイトを参照してください。",
        });
      }
      return json(r.article);
    }),
  );

  server.registerTool(
    "mark_read",
    {
      description:
        "記事を既読にする。id を並べて指定するか、feed_id と before_timestamp で" +
        "フィード単位の一括既読を行う。全体の一括既読はできない。" +
        "before_timestamp には直前に取得した一覧の最大 fetched_at を渡すこと。" +
        "スター済みの記事は一括既読の対象外。",
      inputSchema: {
        ids: z.array(z.string()).optional().describe("既読にする記事の id"),
        feed_id: z.string().optional().describe("フィード単位で既読にする場合"),
        before_timestamp: z
          .string()
          .optional()
          .describe("ISO8601。feed_id 指定時は必須。この時刻までに取得した記事が対象"),
      },
    },
    guard(async ({ ids, feed_id, before_timestamp }) => {
      if (ids && ids.length > 0) {
        const r = await reading.markRead(d, ids);
        if (r.notFound.length > 0) {
          return toolError(
            `${r.updated}件を既読にしました。見つからなかった id: ${r.notFound
              .map((id) => id.value)
              .join(", ")}`,
          );
        }
        return json(r);
      }
      if (feed_id) {
        if (!before_timestamp) {
          // 時点を切らないと、一覧を見せてから実行するまでに
          // Cron が入れた記事まで既読になる
          return toolError(
            "feed_id を指定する場合は before_timestamp が必須です。" +
              "直前の get_unread が返した最大 fetched_at を渡してください。",
          );
        }
        const r = await reading.markReadInFeed(d, { feedId: feed_id, before: before_timestamp });
        return json(
          r.clamped ? { ...r, note: "before_timestamp が未来だったため現在時刻に丸めました。" } : r,
        );
      }
      return toolError("ids または feed_id のどちらかを指定してください。");
    }),
  );

  server.registerTool(
    "star_article",
    {
      description:
        "記事にスターを付ける。スターを付けた記事は未読一覧から外れ、" +
        "一括既読の対象にもならない。「後で読む」として使う。",
      inputSchema: { id: z.string() },
    },
    guard(async ({ id }) => {
      const r = await reading.setStar(d, id, true);
      return r.found ? json(r) : toolError(`記事が見つかりません: ${id}`);
    }),
  );

  server.registerTool(
    "unstar_article",
    {
      description: "スターを外す。未読のままだった記事は未読一覧に戻る。",
      inputSchema: { id: z.string() },
    },
    guard(async ({ id }) => {
      const r = await reading.setStar(d, id, false);
      return r.found ? json(r) : toolError(`記事が見つかりません: ${id}`);
    }),
  );

  server.registerTool(
    "check_feed_health",
    {
      description:
        "フィードの取得状況を確認する。未読が少ない・ゼロのとき、" +
        "特定のフィードの記事を最近見かけないとき、" +
        "取得が止まっていないかを確認したいときに呼ぶ。",
      inputSchema: {},
    },
    async () => json(await reading.inspectHealth(d)),
  );

  return server;
}

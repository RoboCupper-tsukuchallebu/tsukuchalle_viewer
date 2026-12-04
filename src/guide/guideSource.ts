// ロボット PC の lightnav の説明の文書（docs/guide/lightnav-guide.md）を、service-manager の読み取り専用の API から読む。
// ネットが無い会場でも読めるように、文書はロボット PC にある。送るのはファイル名だけで、パスは組み立てない。
import { parseMarkdown, type MarkdownBlock } from "./markdown.ts";
import { buildParameterHelpIndex, type ParameterHelpIndex } from "./parameterHelp.ts";

const requestHeaders = { "X-Requested-With": "tsukuchalle-viewer" };
const guidePath = "/api/services/guide";
/** 説明の文書のファイル名。service-manager の GUIDE_FILE_NAME_PATTERN（小文字・数字・ハイフンの .md）に合う。 */
export const guideFileName = "lightnav-guide.md";

type Fetcher = typeof fetch;

export type GuideDocument = {
  readonly blocks: readonly MarkdownBlock[];
  readonly parameterHelp: ParameterHelpIndex;
};
export type GuideOutcome = { readonly kind: "ok"; readonly document: GuideDocument } | { readonly kind: "error"; readonly message: string };

async function readErrorText(response: Response): Promise<string | null> {
  try {
    const body: unknown = await response.json();
    if (typeof body === "object" && body !== null && "error" in body && typeof body.error === "string") return body.error;
  } catch {
    // 本文が JSON でない（nginx のエラーなど）。
  }
  return null;
}

async function describeFailure(response: Response): Promise<string> {
  if (response.status === 404) {
    return "説明の文書がありません（ロボット PC の lightnav に docs/guide/lightnav-guide.md が無いか、service-manager が古い可能性があります）";
  }
  const reason = await readErrorText(response);
  return `説明の文書を読めませんでした（${String(response.status)}）${reason === null ? "" : `: ${reason}`}`;
}

function parseDocument(text: string): GuideDocument {
  const blocks = parseMarkdown(text);
  return { blocks, parameterHelp: buildParameterHelpIndex(blocks) };
}

async function fetchGuide(fetcher: Fetcher): Promise<GuideOutcome> {
  try {
    const response = await fetcher(`${guidePath}/${guideFileName}`, { headers: requestHeaders, cache: "no-store" });
    if (!response.ok) return { kind: "error", message: await describeFailure(response) };
    const body: unknown = await response.json();
    const text = typeof body === "object" && body !== null && "text" in body ? body.text : undefined;
    if (typeof text !== "string") return { kind: "error", message: "説明の文書の返事の形が違います（service-manager が古い可能性があります）" };
    return { kind: "ok", document: parseDocument(text) };
  } catch {
    return { kind: "error", message: "説明の文書を読めませんでした（service-manager につながりません）" };
  }
}

/**
 * 説明の文書の読み出し口。読めた文書は覚えておき、「？」を何度押しても読み直さない。
 * 読めなかったときは覚えない（次に押したときに、もう一度読む）。読んでいる最中の呼び出しは、同じ読み出しを待つ。
 */
export class GuideSource {
  private readonly fetcher: Fetcher;
  private cachedDocument: GuideDocument | undefined;
  private pendingLoad: Promise<GuideOutcome> | undefined;

  constructor(fetcher: Fetcher = (...fetchArguments) => fetch(...fetchArguments)) {
    this.fetcher = fetcher;
  }

  /** isFresh が true なら、覚えた文書を使わず読み直す（文書全体の画面を開いたときと、読み直しのボタン）。 */
  load(isFresh = false): Promise<GuideOutcome> {
    if (!isFresh && this.cachedDocument !== undefined) {
      return Promise.resolve({ kind: "ok", document: this.cachedDocument });
    }
    this.pendingLoad ??= fetchGuide(this.fetcher).then((outcome) => {
      this.pendingLoad = undefined;
      if (outcome.kind === "ok") {
        this.cachedDocument = outcome.document;
      }
      return outcome;
    });
    return this.pendingLoad;
  }
}

/** 画面で共有する読み出し口。 */
export const sharedGuideSource = new GuideSource();

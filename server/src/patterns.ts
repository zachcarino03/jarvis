// Noticing what Zach keeps coming back to. It reads the saved chat log (data/chats.jsonl) for
// the last 7 days and counts which words show up in several different messages on more than
// one day ("visa" in 4 messages over 3 days). No Claude: plain counting. The brief passes the
// result to Jarvis, who may mention it once and offer a plan.
import fs from "node:fs";
import { CHAT_LOG } from "./search/index.ts";
import { config } from "./config.ts";

const STOP = new Set(("about above after again also always another any anything around because been before being below between both bring brief can cant come could does doing done dont down each even ever every from gave give going good great have having here hey how into just keep know like look make many maybe might more most much need never next nice okay once only other over please really right said same should show since some something still such sure take tell than thanks that thats their them then there these they thing think this those through today tomorrow under until very want well were what when where which while who will with would yeah yesterday your yours jarvis sir hello morning afternoon evening review weekly give open check start tell show find search timer remind play pause volume song music spotify youtube note notes chat").split(" "));
const SYSTEM = /^(good (morning|afternoon|evening)\.|give me my (brief|weekly review))/i;

export interface Pattern { word: string; messages: number; days: number }

/** Words used in 3+ different messages on 2+ different days within the last `days` days. */
export function recurringTopics(days = 7, now = Date.now(), file = CHAT_LOG()): Pattern[] {
    if (!config.chatLog) return [];
    let raw = ""; try { raw = fs.readFileSync(file, "utf8"); } catch { return []; }
    const seen = new Map<string, { msgs: number; days: Set<string> }>();
    for (const line of raw.split("\n")) {
        if (!line) continue;
        let c: any; try { c = JSON.parse(line); } catch { continue; }
        if (!c.at || now - new Date(c.at).getTime() > days * 86400000) continue;
        const text = String(c.user || "");
        if (SYSTEM.test(text.trim())) continue;
        const words = new Set((text.toLowerCase().match(/[a-z][a-z'-]{3,}/g) || []).map((w) => w.replace(/'s$/, "")).filter((w) => !STOP.has(w)));
        for (const w of words) {
            const e = seen.get(w) || { msgs: 0, days: new Set<string>() };
            e.msgs++; e.days.add(String(c.at).slice(0, 10)); seen.set(w, e);
        }
    }
    return [...seen.entries()].filter(([, e]) => e.msgs >= 3 && e.days.size >= 2)
        .map(([word, e]) => ({ word, messages: e.msgs, days: e.days.size }))
        .sort((a, b) => b.messages - a.messages || b.days - a.days).slice(0, 3);
}
export const describePatterns = (p: Pattern[]) => p.map((x) => `“${x.word}” (in ${x.messages} messages over ${x.days} days)`).join(", ");

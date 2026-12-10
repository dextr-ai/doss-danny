import { loadHotel } from '../hotelkit/load.js';
import { promptWithSources } from '../hotelkit/prompt.js';
import { findTopic, formatPromptWithSources, formatTopicList, formatTopicView, topicSummaries, topicView } from '../hotelkit/topics.js';
import { hotelsDir } from '../paths.js';
import { codeApproval, notLiveYetLabel } from '../doss/policy.js';

// Shows a hotel the way it's built, topic by topic.
//   pnpm hotel <hotel>           one line per topic: folder, title, in step, files, settings, facts, not live yet
//   pnpm hotel <hotel> <topic>   one topic: the owner's text, what waits, linked files, and what reaches Danny when
//   pnpm hotel <hotel> --prompt  Danny's voice prompt with the source of each section

const [slug, arg] = process.argv.slice(2);
if (!slug) {
  console.error('usage: pnpm hotel <hotel> [topic | --prompt]');
  process.exit(1);
}
const r = loadHotel(hotelsDir(), slug);
if (!r.ok) {
  console.error(`${slug} doesn't load:\n- ${r.errors.join('\n- ')}`);
  process.exit(1);
}
const b = r.bundle;

if (arg === '--prompt') console.log(formatPromptWithSources(promptWithSources(b, 'voice')));
else if (arg) {
  const s = findTopic(b, arg);
  if (!s) {
    console.error(`No topic "${arg}". Topics: ${(b.sop?.sections ?? []).map((x) => x.id).join(', ')}`);
    process.exit(1);
  }
  console.log(formatTopicView(topicView(b, s), notLiveYetLabel(codeApproval())));
} else console.log(formatTopicList(topicSummaries(b)));

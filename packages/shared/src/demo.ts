/**
 * The Live demo screen's choices, in plain words. `id` is the mock engine's scenario name (apps/api/src/engine/mock/scenarios.ts);
 * a test in the API checks the two lists stay in step. Only simulated leads ever follow these.
 */
export const DEMO_SCENARIOS = [
  { id: 'hot_confirms', label: 'Picks up, keen to start, confirms the slot', detail: 'Answers the first call and is interested now (Hot). Replies 1 to the counselling slot, so counselling is booked.' },
  { id: 'warm_changes_slot', label: 'Picks up, asks for another slot, then confirms', detail: 'Answers the first call, interested later (Warm). Replies 2 to change the slot, then confirms the new one.' },
  { id: 'warm_engages', label: 'Picks up, asks for a callback, then writes back', detail: 'Answers the first call and asks for a callback (Warm). Then writes a message of their own: a good moment to take over the chat.' },
  { id: 'answers_second_try', label: 'Misses the first call, picks up the second', detail: 'Does not answer the first call, so the retry rule runs. Answers the second (Warm) and confirms the slot.' },
  { id: 'never_answers', label: 'Never picks up', detail: 'Every call goes unanswered. After the last try the WhatsApp message goes out anyway, and the lead stays silent.' },
  { id: 'cool_silent', label: 'Picks up, not interested, goes quiet', detail: 'Answers but is not interested (Cool). Moves to Nurture. No reply to any follow-up.' },
  { id: 'silent_to_close', label: 'Picks up, unclear, never replies', detail: 'Answers but the call is unclear (Cool). Gets the whole Day 1, 3, 7, 15, 21 cycle, then 3 silent days close the lead.' },
  { id: 'replies_midway', label: 'Quiet at first, replies after Day 7', detail: 'Answers, interested later (Warm), says nothing at first, then replies after the Day 7 message and the cycle stops.' },
  { id: 'wrong_number', label: 'Wrong number', detail: 'The call reaches the wrong person. The lead is closed as Lost and nothing more is sent.' },
] as const;
export type DemoScenarioId = (typeof DEMO_SCENARIOS)[number]['id'];
export const DEMO_SCENARIO_IDS = DEMO_SCENARIOS.map((s) => s.id) as [DemoScenarioId, ...DemoScenarioId[]];

/** Made-up names for demo leads: a first name from this list, and the family name "Demo", so nobody mistakes one for a real person. */
export const DEMO_FIRST_NAMES = ['Aarav', 'Diya', 'Kabir', 'Ananya', 'Rohan', 'Isha', 'Vihaan', 'Meera', 'Arjun', 'Tara', 'Neel', 'Sana'] as const;

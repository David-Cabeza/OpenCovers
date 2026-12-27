- **In the staff app, a double tap no longer answers the last four questions that asked on their own.** Removing a
  member, rotating the booking key, merging two guest records and making someone the venue creator now ask with the
  shared dialog, which takes no touch in its first half second, nor in the half second after its text changes. The
  words and what each answer does are the same. While an answer is on its way, the button that keeps things as they are
  is off too: Escape and the cross still close the question. A keyboard and a screen reader answer as before.
- `pnpm lint` refuses `DialogContent` and the Radix dialogs in a file of the staff app that is not on the list in
  `biome.json`, so a new question goes through the shared dialog. It also refuses `alert`, `confirm` and `prompt`.

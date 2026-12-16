// Where each commit of a history is drawn, and the lines that join it to its parents.
//
// Nothing here touches the app, so it runs under `node`: test a change to it there.
//
// The commits come newest first, every commit before its parents (`git log --date-order`).
// `lanes[i]` is the commit column i is still waiting for, or null when the column is free.
// A column that ends stays in place (null) until a new tip reuses the leftmost free one,
// so a line that just passes a row always goes straight down.
//
// A row's lines are [fromLane, fromY, toLane, toY, color, loose]: Y is one of TOP, MID,
// BOTTOM and `loose` (1 or 0) marks the dashed line of what is not committed yet.

export const TOP = 0, MID = 1, BOTTOM = 2;

export function layout(commits) {
  const lanes = [];
  const rows = [];
  let colors = 0;
  let width = 0;

  const free = () => {
    const i = lanes.indexOf(null);
    if (i >= 0) return i;
    lanes.push(null);
    return lanes.length - 1;
  };

  for (const commit of commits) {
    const lines = [];
    let lane = lanes.findIndex((c) => c && c.sha === commit.sha);
    let color;
    if (lane < 0) {
      lane = free();
      color = colors++;
    } else {
      color = lanes[lane].color;
    }
    for (let i = 0; i < lanes.length; i++) {
      const cur = lanes[i];
      if (!cur) continue;
      if (cur.sha === commit.sha) {
        lines.push([i, TOP, lane, MID, cur.color, cur.loose]);
        lanes[i] = null;
      } else {
        lines.push([i, TOP, i, BOTTOM, cur.color, cur.loose]);
      }
    }
    lanes[lane] = null;
    for (let p = 0; p < commit.parents.length; p++) {
      const parent = commit.parents[p];
      const waiting = lanes.findIndex((c) => c && c.sha === parent);
      if (p === 0) {
        // The first parent continues in this column and color, unless a column to the
        // left already waits for it: then this branch merges into that one.
        const loose = commit.loose ? 1 : 0;
        let target = waiting;
        if (target < 0 || target > lane) {
          target = lane;
          lanes[lane] = { sha: parent, color, loose };
        }
        lines.push([lane, MID, target, BOTTOM, color, loose]);
      } else {
        // Any other parent (a merge) takes a column and a color of its own.
        let target = waiting;
        if (target < 0) {
          target = free();
          lanes[target] = { sha: parent, color: colors++, loose: 0 };
        }
        lines.push([lane, MID, target, BOTTOM, lanes[target].color, 0]);
      }
    }
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();
    for (const line of lines) width = Math.max(width, line[0] + 1, line[2] + 1);
    width = Math.max(width, lane + 1);
    rows.push({ lane, color, lines });
  }
  return { rows, width };
}

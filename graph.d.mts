// Types for graph.mjs — the implementation stays plain ESM, the web app gets
// real types over the same module. Only the read side is declared: the write
// side is called from plain-ESM code that never sees these types.

/** Node counts by label, straight off Neo4j's count store. */
export interface GraphStats {
  rulings: number;
  checks: number;
  rewinds: number;
  claims: number;
  speakers: number;
  outlets: number;
}

/** What the track-record graph holds about the thing just checked. Sections
 *  are present only when asked for; `connected: false` means the graph is
 *  unreachable or the lane is off, and the UI shows nothing. */
export interface TrackRecord {
  connected: boolean;
  stats?: GraphStats;
  /** Prior runs of this exact claim text, newest first — includes the run
   *  that just finished, which lands in the graph before the report ships. */
  claim?: { checks: { verdict: string | null; date: string | null }[] };
  /** The graph's whole record on a speaker: our own verdicts on claims
   *  attributed to them, and the professional rulings the seed + checks have
   *  connected to them, each as counts by verdict/bucket. */
  speaker?: {
    name: string;
    ourVerdicts: Record<string, number>;
    rulings: Record<string, number>;
  };
  /** Prior rewinds of a Geo entity, newest first, with their tallies. */
  entity?: {
    rewinds: {
      date: string | null;
      accurate: number;
      outdated: number;
      wrong: number;
      unverifiable: number;
    }[];
  };
}

export function readTrackRecord(
  opts: {
    claimText?: string | null;
    speakerName?: string | null;
    entityId?: string | null;
    withStats?: boolean;
  },
  env: Record<string, string | undefined>,
): Promise<TrackRecord>;

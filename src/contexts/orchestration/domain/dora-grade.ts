export type DoraMetric = "deploy_freq" | "cycle_time" | "cfr" | "mttr";
export type DoraGrade = "Elite" | "High" | "Medium" | "Low" | "No data";

/** Where Elite, High and Medium end. The worst mean time to recovery is still Medium. */
const GRADE_LIMITS: Readonly<Record<DoraMetric, readonly [number, number, number]>> = {
  deploy_freq: [7, 1, 0.25],
  cycle_time: [3600, 86_400, 604_800],
  cfr: [5, 10, 15],
  mttr: [3600, 86_400, Number.POSITIVE_INFINITY],
};

/** Nothing to measure is not a perfect score. */
export const gradeOf = (metric: DoraMetric, value: number, samples: number): DoraGrade =>
  samples > 0 ? doraGrade(metric, value) : "No data";

/** Pure DORA metric grading, matching `sw-daemon.sh` `dora_grade`. */
export function doraGrade(metric: DoraMetric, value: number): DoraGrade {
  const [elite, high, medium] = GRADE_LIMITS[metric];
  const reaches = (limit: number) => (metric === "deploy_freq" ? value >= limit : value < limit);
  if (reaches(elite)) return "Elite";
  if (reaches(high)) return "High";
  return metric === "mttr" || reaches(medium) ? "Medium" : "Low";
}

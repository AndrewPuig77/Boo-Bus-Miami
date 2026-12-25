import type { Grade } from "../api";
import { tr } from "../language";

const COLORS: Record<Grade, string> = {
  A: "#15803d",
  B: "#4d7c0f",
  C: "#a16207",
  D: "#c2410c",
  F: "#b91c1c",
};

interface Props {
  grade: Grade | null;
  size?: "small" | "large";
}

/** A route's letter grade; a dash until it has enough judged trips. */
export function GradeBadge({ grade, size = "small" }: Props) {
  return (
    <span
      className={`grade grade--${size}`}
      style={{ background: grade ? COLORS[grade] : "#94a3b8" }}
      title={
        grade
          ? tr("Grade ", "Nota ") + grade
          : tr("Not enough trips yet to grade", "Faltan viajes para calificar")
      }
    >
      {grade ?? "–"}
    </span>
  );
}

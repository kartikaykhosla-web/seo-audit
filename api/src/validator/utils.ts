export function scoreGrade(score: number) {
  if (score >= 90) return "Excellent";
  if (score >= 75) return "Good";
  if (score >= 60) return "Fair";
  if (score >= 45) return "Needs Improvement";
  return "Poor";
}

export function issueToFix(issue: string) {
  if (issue.includes("Missing title")) return "Add missing <title> tag";
  if (issue.includes("Missing meta description")) return "Add meta description";
  if (issue.includes("Canonical")) return "Fix canonical URL";
  if (issue.includes("robots.txt")) return "Fix robots.txt blocking";
  if (issue.includes("Soft 404")) return "Fix soft 404 response";
  return issue;
}

import http from "k6/http";
import { check } from "k6";

// Progressive arrival-rate test to measure saturation point before scaling
// Run against a deployed staging Cloud Run + CDN/Redis target, NOT local laptop.
export const options = {
  scenarios: {
    public_reads: {
      executor: "ramping-arrival-rate",
      startRate: 100,
      timeUnit: "1s",
      preAllocatedVUs: 200,
      maxVUs: 2000,
      stages: [
        { target: 500, duration: "1m" },
        { target: 2000, duration: "2m" },
        { target: 5000, duration: "2m" },
        { target: 10000, duration: "2m" },
      ],
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.02"],
    http_req_duration: ["p(95)<250", "p(99)<600"],
  },
};

const BASE_URL = __ENV.API_BASE_URL || "http://127.0.0.1:8080";

export default function () {
  const res = http.get(`${BASE_URL}/api/v1/public/blogs?page=1&limit=20`);
  check(res, {
    "status is 200 or 429/503 under load": (r) =>
      r.status === 200 || r.status === 429 || r.status === 503,
  });
}

import http from "k6/http";
import { check, sleep } from "k6";

export const options = {
  stages: [
    { duration: "30s", target: 25 },
    { duration: "1m", target: 100 },
    { duration: "30s", target: 0 },
  ],
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<200", "p(99)<500"],
  },
};

const BASE_URL = __ENV.API_BASE_URL || "http://127.0.0.1:8080";

export default function () {
  const healthRes = http.get(`${BASE_URL}/health/live`);
  check(healthRes, { "health 200": (r) => r.status === 200 });

  const sectorsRes = http.get(`${BASE_URL}/api/v1/public/sectors`);
  check(sectorsRes, { "public sectors 200": (r) => r.status === 200 });

  const blogsRes = http.get(`${BASE_URL}/api/v1/public/blogs?limit=10`);
  check(blogsRes, { "public blogs 200": (r) => r.status === 200 });

  const trustRes = http.get(`${BASE_URL}/api/v1/public/trust-score?limit=10`);
  check(trustRes, { "public trust-score 200": (r) => r.status === 200 });

  sleep(0.2);
}

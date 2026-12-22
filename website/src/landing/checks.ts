// The six checks at the wheel. The output is what v17.0.0 printed for these exact files, trimmed to
// the lines that matter. Run them again before you change the version on the page.
export interface Trial {
  /** The file as written. A line that starts with "!" is the one to look at. */
  file: string[];
  out: string[];
  verdict: string;
  why: string;
}
export interface Check {
  id: string;
  name: string;
  ask: string;
  path: string;
  cmd: string;
  bad: Trial;
  good: Trial;
}

export const CHECKS: Check[] = [
  {
    id: "requirements",
    name: "Requirements",
    ask: "Can this be built at all?",
    path: "limits.md",
    cmd: "shipwright spec check --file limits.md",
    bad: {
      file: [
        "REQ-001: The API must allow at least 200 requests per minute.",
        "!REQ-002: The API must allow at most 100 requests per minute.",
      ],
      out: ["requirements: 2 (2 formal constraints)", "satisfiable:  NO — contradiction in REQ-001, REQ-002"],
      verdict: "Refused.",
      why: "No code can satisfy both lines, and it says so before anyone writes some.",
    },
    good: {
      file: [
        "REQ-001: The API must allow at least 200 requests per minute.",
        "!REQ-002: The API must allow at most 500 requests per minute.",
      ],
      out: ["requirements: 2 (2 formal constraints)", "satisfiable:  YES (consistent)"],
      verdict: "Cleared.",
      why: "Between 200 and 500 there’s room for both to be true.",
    },
  },
  {
    id: "infrastructure",
    name: "Infrastructure",
    ask: "Is the database open to the internet?",
    path: "main.tf",
    cmd: "shipwright iac verify --file main.tf --json",
    bad: {
      file: [
        'resource "aws_security_group" "db" {',
        "  ingress {",
        "    from_port   = 5432",
        "    to_port     = 5432",
        '!    cidr_blocks = ["0.0.0.0/0"]',
        "  }",
        "}",
      ],
      out: ['"passed": false,', "\"Security group 'aws_security_group.db' exposes", '  sensitive port 5432 to 0.0.0.0/0."'],
      verdict: "Refused.",
      why: "One line of Terraform would have put Postgres on the public internet.",
    },
    good: {
      file: [
        'resource "aws_security_group" "db" {',
        "  ingress {",
        "    from_port   = 5432",
        "    to_port     = 5432",
        '!    cidr_blocks = ["10.0.0.0/16"]',
        "  }",
        "}",
      ],
      out: ['"passed": true,', '"iacPolicyProved": true,', '"violations": []'],
      verdict: "Cleared.",
      why: "Only your private network can reach it. Kubernetes files work too.",
    },
  },
  {
    id: "apis",
    name: "APIs",
    ask: "Will older clients still understand it?",
    path: "orders.proto",
    cmd: "shipwright contract verify --base main.proto --head orders.proto --json",
    bad: {
      file: ["message Order {", "  string id = 1;", "!  int64 total_cents = 3;", "}"],
      out: ['"passed": false,', '"Order response.total_cents: wire tag changed', '  2 -> 3."'],
      verdict: "Refused.",
      why: "Field 2 became field 3. Clients that shipped last month would lose the total.",
    },
    good: {
      file: ["message Order {", "  string id = 1;", "  int64 total_cents = 2;", "!  string currency = 3;", "}"],
      out: ['"passed": true,', '"structurallyCompatible": true,', '"violations": []'],
      verdict: "Cleared.",
      why: "The old field keeps its number, and the new one gets its own.",
    },
  },
  {
    id: "databases",
    name: "Databases",
    ask: "Will this migration break the running app?",
    path: "users.sql",
    cmd: "shipwright migrate verify --file users.sql --phase expand --json",
    bad: {
      file: ["ALTER TABLE users", "!  DROP COLUMN email;"],
      out: [
        '"passed": false,',
        "\"Destructive DROP forbidden during 'expand' phase",
        '  (use contract phase).",',
        '"Migration missing reversible rollback SQL (downSql)."',
      ],
      verdict: "Refused.",
      why: "The old version of your app still reads that column, and there’s no way back.",
    },
    good: {
      file: [
        "ALTER TABLE users",
        "!  ADD COLUMN contact_email TEXT;",
        "",
        "-- DOWN",
        "ALTER TABLE users",
        "  DROP COLUMN contact_email;",
      ],
      out: ['"passed": true,', '"reversible": true,', '"expandContractProved": true'],
      verdict: "Cleared.",
      why: "Add first, remove later, and write down how to undo it.",
    },
  },
  {
    id: "data",
    name: "Data pipelines",
    ask: "Do customer emails end up somewhere public?",
    path: "pipeline.json",
    cmd: "shipwright data verify --file pipeline.json --json",
    bad: {
      file: [
        '{ "lineage": [{',
        '    "sourceTable": "orders",',
        '    "sourceColumn": "customer_email",',
        '    "sourceClass": "PII",',
        '    "sinkTable": "public_report",',
        '    "sinkMaxClass": "PUBLIC",',
        '!    "declassifier": "none"',
        "}] }",
      ],
      out: ['"passed": false,', '"IFC leak: orders.customer_email (PII) ->', '  public_report (max=PUBLIC) without declassifier."'],
      verdict: "Refused.",
      why: "You declare where each column goes. It finds the one that shouldn’t.",
    },
    good: {
      file: [
        '{ "lineage": [{',
        '    "sourceTable": "orders",',
        '    "sourceColumn": "customer_email",',
        '    "sourceClass": "PII",',
        '    "sinkTable": "public_report",',
        '    "sinkMaxClass": "PUBLIC",',
        '!    "declassifier": "hash_sha256"',
        "}] }",
      ],
      out: ['"passed": true,', '"piiIfcProved": true,', '"ifcViolations": []'],
      verdict: "Cleared.",
      why: "The address is hashed on the way, which this rule accepts.",
    },
  },
  {
    id: "production",
    name: "Production",
    ask: "Is this fix within its limits?",
    path: "alert.json",
    cmd: "shipwright ops verify --file alert.json --json",
    bad: {
      file: [
        '!{ "service": "etcd",',
        '  "namespace": "production",',
        '  "metric": "p99_latency_ms",',
        '  "observed": 1450,',
        '  "threshold": 500,',
        '  "currentReplicas": 4 }',
      ],
      out: ['"passed": false,', '"reason": "Scale etcd 4->6 replicas …",', "\"Target 'etcd' is protected and cannot be", '  mutated autonomously."'],
      verdict: "Refused.",
      why: "Slow or not, nobody scales the cluster’s own database without a person.",
    },
    good: {
      file: [
        '!{ "service": "checkout-api",',
        '  "namespace": "production",',
        '  "metric": "p99_latency_ms",',
        '  "observed": 1450,',
        '  "threshold": 500,',
        '  "currentReplicas": 4 }',
      ],
      out: ['"passed": true,', '"reason": "Scale checkout-api 4->6 replicas …",', '"rollback": { …', '  "targetReplicas": 4,'],
      verdict: "Cleared.",
      why: "The plan stays inside its limits and comes with a rollback. Carrying it out is still up to you.",
    },
  },
];

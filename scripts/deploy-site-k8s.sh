#!/usr/bin/env bash
set -euo pipefail

# Syncs site/ into the Flux GitOps repo (unincorporated/gitops -> flesh-site/)
# so every deployment is 100% declarative, reproducible, and reconciled by Flux.
# Usage:
#   ./scripts/deploy-site-k8s.sh          # generate manifests, commit, and push
#   ./scripts/deploy-site-k8s.sh --no-push # generate manifests only (no commit/push)

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SITE_DIR="$REPO_ROOT/site"
GITOPS_DIR="${GITOPS_DIR:-/mnt/kingston/repos/gitops}"
OUT_DIR="$GITOPS_DIR/flesh-site"
DO_PUSH=1

if [[ "${1:-}" == "--no-push" ]]; then
  DO_PUSH=0
fi

if [[ ! -d "$SITE_DIR" ]]; then
  echo "error: site directory not found at $SITE_DIR" >&2
  exit 1
fi

if [[ ! -d "$GITOPS_DIR/.git" ]]; then
  echo "error: Flux GitOps repo not found at $GITOPS_DIR" >&2
  echo "Clone it first: git clone git@gitlab.com:unincorporated/gitops.git $GITOPS_DIR" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"

python3 - "$SITE_DIR" "$OUT_DIR" <<'PY'
import base64
import hashlib
import os
import sys

site_dir, out_dir = sys.argv[1], sys.argv[2]

root_files = sorted(
    f for f in os.listdir(site_dir)
    if os.path.isfile(os.path.join(site_dir, f)) and not f.startswith(".")
)
fonts_dir = os.path.join(site_dir, "fonts")
font_files = sorted(
    f for f in os.listdir(fonts_dir)
    if os.path.isfile(os.path.join(fonts_dir, f)) and not f.startswith(".")
)

# Deterministic hash so Flux automatically rolls pods whenever site/ or the manifest below changes
h = hashlib.sha256()
for name in root_files:
    p = os.path.join(site_dir, name)
    h.update(f"root/{name}\0".encode())
    h.update(open(p, "rb").read())
for name in font_files:
    p = os.path.join(fonts_dir, name)
    h.update(f"fonts/{name}\0".encode())
    h.update(open(p, "rb").read())
SHA_PLACEHOLDER = "@CONTENT_SHA@"

def yaml_block(text: str, indent: int = 4) -> str:
    pad = " " * indent
    # Ensure trailing newline for clean block scalar (|)
    if not text.endswith("\n"):
        text += "\n"
    return "\n".join(pad + line if line else "" for line in text.splitlines())

# 1. Generate flesh-site-content.yml (root ConfigMap + fonts ConfigMap)
parts = []
parts.append(
    "apiVersion: v1\n"
    "kind: ConfigMap\n"
    "metadata:\n"
    "  name: flesh-site-root\n"
    "  namespace: flesh-site\n"
    "data:"
)
for name in root_files:
    raw = open(os.path.join(site_dir, name), "r", encoding="utf-8").read()
    parts.append(f"  {name}: |\n{yaml_block(raw, 4)}")

parts.append("---")
parts.append(
    "apiVersion: v1\n"
    "kind: ConfigMap\n"
    "metadata:\n"
    "  name: flesh-site-fonts\n"
    "  namespace: flesh-site"
)
text_fonts = [f for f in font_files if f.endswith(".css")]
bin_fonts = [f for f in font_files if not f.endswith(".css")]
if text_fonts:
    parts.append("data:")
    for name in text_fonts:
        raw = open(os.path.join(fonts_dir, name), "r", encoding="utf-8").read()
        parts.append(f"  {name}: |\n{yaml_block(raw, 4)}")
if bin_fonts:
    parts.append("binaryData:")
    for name in bin_fonts:
        b64 = base64.b64encode(open(os.path.join(fonts_dir, name), "rb").read()).decode("ascii")
        parts.append(f"  {name}: {b64}")

with open(os.path.join(out_dir, "flesh-site-content.yml"), "w", encoding="utf-8") as f:
    f.write("\n".join(parts) + "\n")

# Both hosts share one server config. On business.flesh.sh nginx also rewrites the page's install
# commands to that host and turns on Business mode in the installers.
SERVER = """    server {
        listen @LISTEN@;
        server_name @NAMES@;
        server_tokens off;
        root /srv/www;
        index index.html;
@EXTRA@
        location = /health {
            access_log off;
            default_type text/plain;
            return 200 "ok\\n";
        }

        # Block any hidden dotfiles
        location ~ /\\. {
            return 404;
        }

        add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
        add_header X-Content-Type-Options "nosniff" always;
        add_header X-Frame-Options "DENY" always;
        add_header Referrer-Policy "no-referrer" always;
        add_header Permissions-Policy "geolocation=(), microphone=(), camera=(), payment=()" always;
        add_header Content-Security-Policy "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'; connect-src 'none'" always;

        # Always revalidate. Otherwise Cloudflare keeps scripts for 4h, including an old copy
        # fetched under a new ?v= while a rollout is still in progress. "private" keeps it from
        # caching them and from rewriting this header to max-age=14400 for browsers.
        add_header Cache-Control "private, no-cache" always;

        location /fonts/ {
            alias /srv/www/fonts/;
            add_header Cache-Control "public, max-age=31536000, immutable" always;
            add_header X-Content-Type-Options "nosniff" always;
            try_files $uri =404;
        }

        location = /install.sh {
            default_type text/plain;
            charset utf-8;
            add_header Cache-Control "no-store" always;
            add_header X-Content-Type-Options "nosniff" always;
            try_files /install.sh =404;
        }

        location = /install.ps1 {
            default_type text/plain;
            charset utf-8;
            add_header Cache-Control "no-store" always;
            add_header X-Content-Type-Options "nosniff" always;
            try_files /install.ps1 =404;
        }

        location / {
            autoindex off;
            try_files $uri $uri/ =404;
        }
    }"""

def server(listen: str, names: str, extra: str = "") -> str:
    return SERVER.replace("@LISTEN@", listen).replace("@NAMES@", names).replace("@EXTRA@", extra)

BUSINESS_REWRITES = [
    ("https://flesh.sh/install.", "https://business.flesh.sh/install.", ["index.html"]),
    ("SITE_STYLE=flesh", "SITE_STYLE=business", ["install.sh"]),
    ("SiteStyle = 'flesh'", "SiteStyle = 'business'", ["install.ps1"]),
]
for old, _, names in BUSINESS_REWRITES:
    for name in names:
        if old not in open(os.path.join(site_dir, name), encoding="utf-8").read():
            sys.exit(f"error: {name} no longer contains {old!r}, so business.flesh.sh would not get Business mode")

site_server = server("8080 default_server", "flesh.sh _") + "\n"
business_server = server("8080", "business.flesh.sh", """
        sub_filter_once off;
        sub_filter_types text/plain;
""" + "".join(f'        sub_filter "{old}" "{new}";\n' for old, new, _ in BUSINESS_REWRITES)) + "\n"

# 2. Generate flesh-site.yml (nginx ConfigMap + Deployment + Service + Ingress + NetworkPolicy)
manifest = f"""apiVersion: v1
kind: ConfigMap
metadata:
  name: flesh-site-nginx
  namespace: flesh-site
data:
  default.conf: |
    server {{
        listen 8080;
        server_name www.flesh.sh flesh.panastra.dev;
        server_tokens off;
        location = /health {{
            access_log off;
            default_type text/plain;
            return 200 "ok\\n";
        }}
        return 301 https://flesh.sh$request_uri;
    }}

{site_server}
{business_server}---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: flesh-site
  namespace: flesh-site
  labels:
    app: flesh-site
spec:
  replicas: 2
  selector:
    matchLabels:
      app: flesh-site
  template:
    metadata:
      labels:
        app: flesh-site
      annotations:
        flesh.panastra.dev/content-sha256: "{SHA_PLACEHOLDER}"
    spec:
      automountServiceAccountToken: false
      enableServiceLinks: false
      topologySpreadConstraints:
        - maxSkew: 1
          topologyKey: kubernetes.io/hostname
          whenUnsatisfiable: ScheduleAnyway
          labelSelector:
            matchLabels:
              app: flesh-site
          matchLabelKeys:
            - pod-template-hash
      securityContext:
        runAsNonRoot: true
        runAsUser: 101
        runAsGroup: 101
        fsGroup: 101
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: web
          image: nginxinc/nginx-unprivileged:1.27-alpine
          imagePullPolicy: IfNotPresent
          ports:
            - containerPort: 8080
              name: http
          # Keep serving until Traefik has dropped this pod from its server list, which takes a few
          # seconds. Without this, each replaced pod causes about 2s of 502s and timeouts.
          lifecycle:
            preStop:
              exec:
                command: ["sleep", "10"]
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop: [ALL]
          startupProbe:
            httpGet:
              path: /health
              port: 8080
            periodSeconds: 1
            timeoutSeconds: 3
            failureThreshold: 60
          readinessProbe:
            httpGet:
              path: /health
              port: 8080
            periodSeconds: 10
            timeoutSeconds: 3
            failureThreshold: 3
          livenessProbe:
            httpGet:
              path: /health
              port: 8080
            periodSeconds: 15
            timeoutSeconds: 5
            failureThreshold: 3
          resources:
            requests:
              cpu: 10m
              memory: 16Mi
            limits:
              cpu: 100m
              memory: 64Mi
          volumeMounts:
            - name: nginx-conf
              mountPath: /etc/nginx/conf.d/default.conf
              subPath: default.conf
              readOnly: true
            - name: site-root
              mountPath: /srv/www
              readOnly: true
            - name: site-fonts
              mountPath: /srv/www/fonts
              readOnly: true
            - name: tmp
              mountPath: /tmp
            - name: cache
              mountPath: /var/cache/nginx
            - name: run
              mountPath: /var/run
      volumes:
        - name: nginx-conf
          configMap:
            name: flesh-site-nginx
        - name: site-root
          configMap:
            name: flesh-site-root
        - name: site-fonts
          configMap:
            name: flesh-site-fonts
        - name: tmp
          emptyDir:
            sizeLimit: 16Mi
        - name: cache
          emptyDir:
            sizeLimit: 16Mi
        - name: run
          emptyDir:
            sizeLimit: 4Mi
---
apiVersion: v1
kind: Service
metadata:
  name: flesh-site
  namespace: flesh-site
  labels:
    app: flesh-site
spec:
  type: ClusterIP
  selector:
    app: flesh-site
  ports:
    - name: http
      port: 80
      targetPort: 8080
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: flesh-site-ingress
  namespace: flesh-site
spec:
  ingressClassName: traefik
  tls:
    - hosts:
        - flesh.sh
        - business.flesh.sh
        - www.flesh.sh
      secretName: flesh-sh-tls
    - hosts:
        - flesh.panastra.dev
      secretName: flesh-panastra-tls
  rules:
    - host: flesh.sh
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: flesh-site
                port:
                  number: 80
    - host: business.flesh.sh
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: flesh-site
                port:
                  number: 80
    - host: www.flesh.sh
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: flesh-site
                port:
                  number: 80
    - host: flesh.panastra.dev
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: flesh-site
                port:
                  number: 80
---
# Only Traefik ingress may connect, and the site itself connects to nothing.
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: flesh-site
  namespace: flesh-site
spec:
  podSelector:
    matchLabels:
      app: flesh-site
  policyTypes: [Ingress, Egress]
  ingress:
    - from:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: kube-system
          podSelector:
            matchLabels:
              app.kubernetes.io/name: traefik
      ports:
        - protocol: TCP
          port: 8080
  egress: []
"""

h.update(manifest.encode())
content_sha = h.hexdigest()[:16]
manifest = manifest.replace(SHA_PLACEHOLDER, content_sha)

with open(os.path.join(out_dir, "flesh-site.yml"), "w", encoding="utf-8") as f:
    f.write(manifest)

print(f"Generated Flux manifests in {out_dir} (content-sha256={content_sha}, {len(root_files)} root + {len(font_files)} font files)")
PY

if [[ "$DO_PUSH" -eq 1 ]]; then
  cd "$GITOPS_DIR"
  git add flesh-site/ clusters/pi/flesh-site.yaml clusterwide/namespaces.yml clusterwide/clusterissuer-letsencrypt-http01.yml CLAUDE.md 2>/dev/null || git add flesh-site/
  if git diff --cached --quiet; then
    echo "No changes in $GITOPS_DIR — Flux is already up to date."
  else
    git commit -m "feat(flesh-site): sync static site manifests for flesh.sh"
    git push origin main
    echo "Pushed to unincorporated/gitops main — Flux will reconcile within ~5s."
  fi
fi

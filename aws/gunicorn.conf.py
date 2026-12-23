"""Gunicorn production configuration for Movie Magic on AWS EC2."""

import multiprocessing

# Unix socket shared with Nginx (zero exposed TCP port to the public)
bind = "unix:/run/movie-magic/movie-magic.sock"
workers = max(2, multiprocessing.cpu_count() * 2 + 1)
worker_class = "gthread"
threads = 2
timeout = 60
keepalive = 5

# Process hygiene
max_requests = 1000
max_requests_jitter = 100
preload_app = False

# Logging to stdout/stderr (captured by systemd journald & CloudWatch Agent)
accesslog = "-"
errorlog = "-"
loglevel = "info"
access_log_format = '%(h)s %(l)s %(u)s %(t)s "%(r)s" %(s)s %(b)s "%(f)s" "%(a)s" %(D)sus'

"""
Movie Magic — Midnight Premiere (AWS Python Flask Edition)
Stack: Flask + Boto3 (DynamoDB, SNS, CloudWatch Logs) + SQLite Local Demo Mode + TMDB API.

Highlights:
- Supports STORAGE_MODE=local (persistent SQLite, zero AWS credentials required),
  STORAGE_MODE=dynamodb (Amazon DynamoDB + SNS via EC2 IAM Role MovieMagicEC2Role),
  or STORAGE_MODE=auto (uses DynamoDB only when AWS credentials are detected).
- Strictly reuses existing DynamoDB tables & GSIs (no duplicate tables created):
    * USERS_TABLE    (default: MovieMagic_Users, PK: email)
    * MOVIES_TABLE   (default: MovieMagic_Movies, PK: movie_id, GSI: LanguageStatusIndex)
    * BOOKINGS_TABLE (default: MovieMagic_Bookings, PK: booking_id, GSI: UserBookingsIndex)
- Never hardcodes AWS access keys or secrets (uses Boto3 default credential provider chain).
- Serves both the existing Jinja2 HTML pages and full REST JSON API (/api/*) with safe CORS.
- Supports HttpOnly session cookies + CSRF tokens (for HTML forms) AND HMAC Bearer tokens (for React SPA).
- Atomic double-booking prevention in BOTH modes:
    * DynamoDB: TransactWriteItems conditional LOCK# items with attribute_not_exists(booking_id)
    * SQLite  : BEGIN IMMEDIATE transaction with UNIQUE lock_key primary key
"""

from __future__ import annotations

import base64
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from decimal import Decimal
import hashlib
import hmac
import io
import json
import logging
import os
from pathlib import Path
import re
import secrets
import sqlite3
import threading
import time
from typing import Any, Iterator

import boto3
from boto3.dynamodb.conditions import Key
from botocore.exceptions import BotoCoreError, ClientError
from dotenv import load_dotenv
from flask import (
    Flask,
    abort,
    jsonify,
    redirect,
    render_template,
    request,
    session,
    url_for,
)
import qrcode
import requests
from werkzeug.security import check_password_hash, generate_password_hash

load_dotenv()

# ---------------------------------------------------------------------------
# Configuration (ZERO hardcoded AWS credentials — EC2 IAM Role provides creds)
# ---------------------------------------------------------------------------
BASE_DIR = Path(__file__).resolve().parent


def _clean_secret(val: str, name: str = "") -> str:
    s = (val or "").strip().strip("'\"")
    if name:
        s = re.sub(rf"^{re.escape(name)}\s*=\s*", "", s, flags=re.IGNORECASE).strip().strip("'\"")
    return re.sub(r"[.,;\s]+$", "", s)


AWS_REGION = _clean_secret(os.environ.get("AWS_REGION", "ap-south-1"), "AWS_REGION") or "ap-south-1"
USERS_TABLE_NAME = (
    os.environ.get("USERS_TABLE")
    or os.environ.get("DDB_USERS_TABLE")
    or "MovieMagic_Users"
).strip()
MOVIES_TABLE_NAME = (
    os.environ.get("MOVIES_TABLE")
    or os.environ.get("DDB_MOVIES_TABLE")
    or "MovieMagic_Movies"
).strip()
BOOKINGS_TABLE_NAME = (
    os.environ.get("BOOKINGS_TABLE")
    or os.environ.get("DDB_BOOKINGS_TABLE")
    or "MovieMagic_Bookings"
).strip()
SNS_TOPIC_ARN = _clean_secret(os.environ.get("SNS_TOPIC_ARN", ""), "SNS_TOPIC_ARN")
RAW_STORAGE_MODE = (os.environ.get("STORAGE_MODE", "local") or "local").strip().lower()
LOCAL_DB_PATH = Path(
    os.environ.get("LOCAL_DB_PATH", str(BASE_DIR / "data" / "movie_magic_local.db"))
).expanduser()

TMDB_API_KEY = re.sub(
    r"\s+",
    "",
    re.sub(
        r"^Bearer\s+",
        "",
        _clean_secret(os.environ.get("TMDB_API_KEY", ""), "TMDB_API_KEY"),
        flags=re.IGNORECASE,
    ),
)
COOKIE_SECURE = os.environ.get("COOKIE_SECURE", "false").lower() == "true"
ENABLE_CLOUDWATCH_LOGS = os.environ.get("ENABLE_CLOUDWATCH_LOGS", "false").lower() == "true"
CLOUDWATCH_LOG_GROUP = os.environ.get("CLOUDWATCH_LOG_GROUP", "/movie-magic/app").strip()
CLOUDWATCH_LOG_STREAM = os.environ.get("CLOUDWATCH_LOG_STREAM", "ec2-web").strip()

# Safe CORS allowlist (comma-separated origins; never "*" when credentials are enabled)
ALLOWED_ORIGINS = [
    o.strip().rstrip("/")
    for o in os.environ.get("ALLOWED_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000").split(",")
    if o.strip()
]

TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60
APP_SECRET_KEY = os.environ.get("FLASK_SECRET_KEY") or secrets.token_hex(32)

app = Flask(__name__)
app.config.update(
    SECRET_KEY=APP_SECRET_KEY,
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=COOKIE_SECURE,
    PERMANENT_SESSION_LIFETIME=timedelta(days=7),
)


def _resolve_storage_mode() -> str:
    if RAW_STORAGE_MODE in ("local", "sqlite", "json", "demo"):
        return "local"
    if RAW_STORAGE_MODE in ("dynamodb", "aws"):
        return "dynamodb"
    if RAW_STORAGE_MODE == "auto":
        try:
            creds = boto3.Session(region_name=AWS_REGION).get_credentials()
            return "dynamodb" if creds is not None else "local"
        except Exception:
            return "local"
    return "local"


STORAGE_MODE = _resolve_storage_mode()
USE_DYNAMODB = STORAGE_MODE == "dynamodb"


# ---------------------------------------------------------------------------
# Structured JSON + Optional CloudWatch Logging
# ---------------------------------------------------------------------------
class JsonLogFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "ts": datetime.now(timezone.utc).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "msg": record.getMessage(),
        }
        if hasattr(record, "extra_data") and isinstance(record.extra_data, dict):
            payload.update(record.extra_data)
        return json.dumps(payload, default=str)


def setup_logging() -> logging.Logger:
    log = logging.getLogger("movie_magic")
    log.setLevel(logging.INFO)
    if log.handlers:
        return log

    stream_handler = logging.StreamHandler()
    stream_handler.setFormatter(JsonLogFormatter())
    log.addHandler(stream_handler)

    if USE_DYNAMODB and ENABLE_CLOUDWATCH_LOGS:
        try:
            import watchtower  # type: ignore

            cw_client = boto3.client("logs", region_name=AWS_REGION)
            cw_handler = watchtower.CloudWatchLogHandler(
                boto3_client=cw_client,
                log_group_name=CLOUDWATCH_LOG_GROUP,
                log_stream_name=CLOUDWATCH_LOG_STREAM,
                create_log_group=True,
            )
            cw_handler.setFormatter(JsonLogFormatter())
            log.addHandler(cw_handler)
            log.info("CloudWatch Logs handler attached")
        except Exception as exc:  # pragma: no cover - local fallback
            log.warning(
                "CloudWatch handler unavailable; using stdout JSON logs",
                extra={"extra_data": {"reason": str(exc)[:180]}},
            )
    return log


logger = setup_logging()
logger.info(
    "Movie Magic Flask starting",
    extra={
        "extra_data": {
            "storage_mode": STORAGE_MODE,
            "region": AWS_REGION,
            "users_table": USERS_TABLE_NAME,
            "movies_table": MOVIES_TABLE_NAME,
            "bookings_table": BOOKINGS_TABLE_NAME,
            "sns_configured": bool(SNS_TOPIC_ARN),
        }
    },
)

# ---------------------------------------------------------------------------
# AWS Boto3 Clients (initialized ONLY in dynamodb mode — IAM Role chain)
# ---------------------------------------------------------------------------
dynamodb = None
dynamodb_client = None
sns_client = None
users_table = None
movies_table = None
bookings_table = None

if USE_DYNAMODB:
    dynamodb = boto3.resource("dynamodb", region_name=AWS_REGION)
    dynamodb_client = boto3.client("dynamodb", region_name=AWS_REGION)
    sns_client = boto3.client("sns", region_name=AWS_REGION)
    users_table = dynamodb.Table(USERS_TABLE_NAME)
    movies_table = dynamodb.Table(MOVIES_TABLE_NAME)
    bookings_table = dynamodb.Table(BOOKINGS_TABLE_NAME)


# ---------------------------------------------------------------------------
# Persistent SQLite Local Demo Store (zero AWS credentials required)
# ---------------------------------------------------------------------------
_LOCAL_DB_LOCK = threading.RLock()


def _init_local_db() -> None:
    LOCAL_DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(str(LOCAL_DB_PATH), timeout=10) as conn:
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA foreign_keys=ON;")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
                email TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                name TEXT NOT NULL,
                contact_email TEXT DEFAULT '',
                phone TEXT DEFAULT '',
                password_hash TEXT NOT NULL,
                created_at TEXT NOT NULL,
                sns_subscription_status TEXT DEFAULT 'demo_ready',
                sns_subscription_message TEXT DEFAULT '',
                sns_subscription_arn TEXT DEFAULT ''
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS movies (
                movie_id TEXT PRIMARY KEY,
                lang_status TEXT NOT NULL,
                popularity_key TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                cached_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_movies_lang_status ON movies (lang_status, popularity_key DESC)"
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS bookings (
                booking_id TEXT PRIMARY KEY,
                user_email TEXT NOT NULL,
                created_at TEXT NOT NULL,
                payload_json TEXT NOT NULL
            )
            """
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_bookings_user ON bookings (user_email, created_at DESC)"
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS seat_locks (
                lock_key TEXT PRIMARY KEY,
                booking_id TEXT NOT NULL,
                user_email TEXT NOT NULL,
                created_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_seat_locks_booking ON seat_locks (booking_id)"
        )
        conn.commit()


@contextmanager
def _local_conn(write: bool = False) -> Iterator[sqlite3.Connection]:
    with _LOCAL_DB_LOCK:
        conn = sqlite3.connect(str(LOCAL_DB_PATH), timeout=10, isolation_level=None)
        conn.row_factory = sqlite3.Row
        try:
            if write:
                conn.execute("BEGIN IMMEDIATE")
            yield conn
            if write:
                conn.execute("COMMIT")
        except Exception:
            if write:
                try:
                    conn.execute("ROLLBACK")
                except Exception:
                    pass
            raise
        finally:
            conn.close()


if not USE_DYNAMODB:
    _init_local_db()


# ---------------------------------------------------------------------------
# Domain Constants (Languages, Cities, Theatres, Pricing, Curated Fallback)
# ---------------------------------------------------------------------------
LANGUAGE_LABELS = {"te": "Telugu", "hi": "Hindi", "en": "English", "ta": "Tamil"}
LANGUAGE_NATIVE = {"te": "తెలుగు", "hi": "हिन्दी", "en": "English", "ta": "தமிழ்"}
VALID_LANGUAGES = set(LANGUAGE_LABELS.keys())

CITIES = ["Hyderabad", "Mumbai", "Bengaluru", "Chennai", "Delhi NCR", "Kochi", "Pune", "Kolkata"]

PRICING = {
    "Silver": 180,
    "Gold": 290,
    "Recliner": 490,
    "convenience_fee_per_seat": 30,
    "convenienceFeePerSeat": 30,
    "gst_rate": 0.18,
    "gstRate": 0.18,
}

THEATRE_TEMPLATES = [
    {
        "template_id": "t1",
        "name": "Lumiere Grand IMAX",
        "area": "Central District",
        "address": "Plot 14, Cinema Boulevard, Central District",
        "rating": 4.5,
        "formats": ["IMAX Laser", "Dolby Atmos"],
        "times": ["10:15 AM", "01:30 PM", "04:45 PM", "07:45 PM", "10:50 PM"],
        "screen_label": "Audi 1 · IMAX",
        "screen_id": "lumiere-audi-1",
        "amenities": ["M-Ticket", "Dolby Atmos", "Food Court", "Valet Parking"],
        "info": "Classic multi-screen rectangular auditoriums built for crystal-clear sightlines.",
    },
    {
        "template_id": "t2",
        "name": "Velvet Luxe Recliner Lounge",
        "area": "Westgate Avenue",
        "address": "Level 4, Westgate Promenade, Westgate Avenue",
        "rating": 4.9,
        "formats": ["4K HDR", "Dolby Atmos"],
        "times": ["11:00 AM", "02:15 PM", "05:30 PM", "08:30 PM"],
        "screen_label": "Luxe Suite 1 · Royal Recliners",
        "screen_id": "velvet-suite-1",
        "amenities": ["All Recliners", "Gourmet Dining", "Couple Cabins", "Lounge Access"],
        "info": "Ultra-luxury boutique lounge featuring motorized leather recliners and personal side tables.",
    },
    {
        "template_id": "t3",
        "name": "Titan IMAX Dome",
        "area": "Heritage Quarter",
        "address": "Titan Square, Heritage Quarter",
        "rating": 4.8,
        "formats": ["IMAX Laser", "12-Ch Audio"],
        "times": ["09:45 AM", "12:55 PM", "04:10 PM", "07:15 PM", "10:25 PM"],
        "screen_label": "IMAX Screen 1 · Mega Curved Dome",
        "screen_id": "titan-imax-1",
        "amenities": ["IMAX Laser", "12-Ch Audio", "Wide Stadium", "Wheelchair Friendly"],
        "info": "Flagship steep-raked stadium multiplex anchored by a towering curved IMAX screen.",
    },
    {
        "template_id": "t4",
        "name": "Obsidian Premiere Amphitheatre",
        "area": "Lakeside Boulevard",
        "address": "Pier 9, Lakeside Boulevard",
        "rating": 4.7,
        "formats": ["RGB Laser", "DTS:X Spatial"],
        "times": ["03:15 PM", "06:30 PM", "09:45 PM"],
        "screen_label": "Hall A · Premiere Amphitheatre",
        "screen_id": "obsidian-hall-a",
        "amenities": ["VIP Balcony", "DTS:X / Atmos", "3D Laser", "Reserved Entry"],
        "info": "Fan-shaped amphitheatre hall with gold-ribbed acoustic walls and elevated VIP balcony.",
    },
]

FALLBACK_GENRES = [
    {"id": 28, "name": "Action"},
    {"id": 12, "name": "Adventure"},
    {"id": 35, "name": "Comedy"},
    {"id": 80, "name": "Crime"},
    {"id": 18, "name": "Drama"},
    {"id": 27, "name": "Horror"},
    {"id": 878, "name": "Science Fiction"},
    {"id": 53, "name": "Thriller"},
]

CURATED_FALLBACK_MOVIES: list[dict[str, Any]] = [
    {
        "id": 900001, "title": "Pushpa 2: The Rule", "original_title": "పుష్ప 2: ది రూల్", "language": "te",
        "status": "now_playing", "release_date": "2024-12-05", "vote_average": 8.1, "vote_count": 4820,
        "popularity": 98.0, "genre_ids": [28, 80, 18], "genres": ["Action", "Crime", "Drama"],
        "runtime": 201, "tagline": "Wildfire never slows down.", "director": "Sukumar",
        "overview": "Pushpa Raj tightens his grip on the red sandalwood syndicate while facing ruthless rivals.",
        "trailer_key": "g3JUbgOHgdw", "trailer_name": "Pushpa 2: The Rule — Official Telugu Trailer",
        "cast": [{"id": 101, "name": "Allu Arjun", "character": "Pushpa Raj"}, {"id": 102, "name": "Rashmika Mandanna", "character": "Srivalli"}],
    },
    {
        "id": 900002, "title": "Devara: Part 1", "original_title": "దేవర", "language": "te",
        "status": "now_playing", "release_date": "2024-09-27", "vote_average": 7.4, "vote_count": 2940,
        "popularity": 92.0, "genre_ids": [28, 18, 53], "genres": ["Action", "Drama", "Thriller"],
        "runtime": 176, "tagline": "Fear guards the coast.", "director": "Koratala Siva",
        "overview": "Along a secluded coastal village ruled by smugglers, a fearless chieftain confronts betrayal.",
        "trailer_key": "5cx7rvMvAWo", "trailer_name": "Devara: Part 1 — Official Telugu Trailer",
        "cast": [{"id": 104, "name": "N. T. Rama Rao Jr.", "character": "Devara / Vara"}, {"id": 105, "name": "Saif Ali Khan", "character": "Bhaira"}],
    },
    {
        "id": 900003, "title": "Guntur Kaaram", "original_title": "గుంటూరు కారం", "language": "te",
        "status": "now_playing", "release_date": "2024-01-12", "vote_average": 7.1, "vote_count": 1860,
        "popularity": 85.0, "genre_ids": [28, 18, 35], "genres": ["Action", "Drama", "Comedy"],
        "runtime": 159, "tagline": "Highly inflammable mass drama.", "director": "Trivikram Srinivas",
        "overview": "Estranged from his mother for years, a fiery Guntur local is pulled into a tangled family feud.",
        "trailer_key": "DYLG65xz55U", "trailer_name": "Guntur Kaaram — Official Telugu Trailer",
        "cast": [{"id": 107, "name": "Mahesh Babu", "character": "Venkata Ramana"}, {"id": 108, "name": "Sreeleela", "character": "Amukta"}],
    },
    {
        "id": 900004, "title": "RRR", "original_title": "రౌద్రం రణం రుధిరం", "language": "te",
        "status": "now_playing", "release_date": "2022-03-25", "vote_average": 8.4, "vote_count": 7420,
        "popularity": 96.0, "genre_ids": [28, 12, 18], "genres": ["Action", "Adventure", "Drama"],
        "runtime": 187, "tagline": "Rise, roar, revolt.", "director": "S. S. Rajamouli",
        "overview": "Two legendary revolutionaries forge an unbreakable bond before confronting a colonial storm.",
        "trailer_key": "NgBoMJy386M", "trailer_name": "RRR — Official Telugu Trailer",
        "cast": [{"id": 110, "name": "N. T. Rama Rao Jr.", "character": "Komaram Bheem"}, {"id": 111, "name": "Ram Charan", "character": "Alluri Sitarama Raju"}],
    },
    {
        "id": 900005, "title": "Salaar: Cease Fire - Part 1", "original_title": "సలార్", "language": "te",
        "status": "upcoming", "release_date": "2025-12-22", "vote_average": 7.9, "vote_count": 3180,
        "popularity": 91.0, "genre_ids": [28, 80, 53], "genres": ["Action", "Crime", "Thriller"],
        "runtime": 175, "tagline": "The most violent men called him one man — Salaar.", "director": "Prashanth Neel",
        "overview": "Inside the walled city-state of Khansaar, a solemn promise binds two childhood friends.",
        "trailer_key": "piaih23wv_U", "trailer_name": "Salaar — Official Telugu Trailer",
        "cast": [{"id": 113, "name": "Prabhas", "character": "Deva"}, {"id": 114, "name": "Prithviraj Sukumaran", "character": "Vardharaja Mannar"}],
    },
    {
        "id": 900006, "title": "Baahubali 2: The Conclusion", "original_title": "బాహుబలి 2: ది కన్‌క్లూజన్", "language": "te",
        "status": "upcoming", "release_date": "2025-10-18", "vote_average": 8.6, "vote_count": 8910,
        "popularity": 94.0, "genre_ids": [28, 12, 18], "genres": ["Action", "Adventure", "Drama"],
        "runtime": 167, "tagline": "Special IMAX Re-Release Premiere.", "director": "S. S. Rajamouli",
        "overview": "Mahendra Baahubali uncovers the truth about his father and returns to reclaim Mahishmati.",
        "trailer_key": "G62HrubdD6o", "trailer_name": "Baahubali 2 — Official Telugu Trailer",
        "cast": [{"id": 116, "name": "Prabhas", "character": "Baahubali"}, {"id": 117, "name": "Rana Daggubati", "character": "Bhallaladeva"}],
    },
    {
        "id": 900007, "title": "Stree 2", "original_title": "स्त्री 2", "language": "hi",
        "status": "now_playing", "release_date": "2024-08-15", "vote_average": 7.8, "vote_count": 3640,
        "popularity": 95.0, "genre_ids": [27, 35], "genres": ["Horror", "Comedy"],
        "runtime": 147, "tagline": "Sarkate ka aatank returns to Chanderi.", "director": "Amar Kaushik",
        "overview": "Vicky and his gang reunite with a mysterious ally to protect the town of Chanderi.",
        "trailer_key": "VlvOgk5BHS4", "trailer_name": "Stree 2 — Official Hindi Trailer",
        "cast": [{"id": 201, "name": "Rajkummar Rao", "character": "Vicky"}, {"id": 202, "name": "Shraddha Kapoor", "character": "Stree"}],
    },
    {
        "id": 900008, "title": "Jawan", "original_title": "जवान", "language": "hi",
        "status": "now_playing", "release_date": "2023-09-07", "vote_average": 7.6, "vote_count": 4120,
        "popularity": 90.0, "genre_ids": [28, 53, 80], "genres": ["Action", "Thriller", "Crime"],
        "runtime": 169, "tagline": "Ready for the mission.", "director": "Atlee",
        "overview": "A vigilante driven by a personal oath leads daring missions to expose systemic injustice.",
        "trailer_key": "COv52Qyctws", "trailer_name": "Jawan — Official Hindi Trailer",
        "cast": [{"id": 204, "name": "Shah Rukh Khan", "character": "Vikram Rathore / Azad"}, {"id": 205, "name": "Nayanthara", "character": "Narmada"}],
    },
    {
        "id": 900009, "title": "Animal", "original_title": "एनिमल", "language": "hi",
        "status": "now_playing", "release_date": "2023-12-01", "vote_average": 7.2, "vote_count": 3890,
        "popularity": 88.0, "genre_ids": [28, 80, 18], "genres": ["Action", "Crime", "Drama"],
        "runtime": 201, "tagline": "A father-son obsession pushed to the edge.", "director": "Sandeep Reddy Vanga",
        "overview": "A fiercely devoted son descends into a violent underworld war after an attack on his father.",
        "trailer_key": "8FkLRUJj-o0", "trailer_name": "Animal — Official Hindi Trailer",
        "cast": [{"id": 207, "name": "Ranbir Kapoor", "character": "Ranvijay Singh"}, {"id": 208, "name": "Anil Kapoor", "character": "Balbir Singh"}],
    },
    {
        "id": 900010, "title": "Pathaan", "original_title": "पठान", "language": "hi",
        "status": "upcoming", "release_date": "2025-11-14", "vote_average": 7.3, "vote_count": 3250,
        "popularity": 86.0, "genre_ids": [28, 12, 53], "genres": ["Action", "Adventure", "Thriller"],
        "runtime": 146, "tagline": "Special Encore Screening.", "director": "Siddharth Anand",
        "overview": "An exiled intelligence operative races to stop a mercenary plotting a devastating attack.",
        "trailer_key": "vqu4z34wENw", "trailer_name": "Pathaan — Official Hindi Trailer",
        "cast": [{"id": 210, "name": "Shah Rukh Khan", "character": "Pathaan"}, {"id": 211, "name": "Deepika Padukone", "character": "Rubina"}],
    },
    {
        "id": 900011, "title": "Dune: Part Two", "original_title": "Dune: Part Two", "language": "en",
        "status": "now_playing", "release_date": "2024-03-01", "vote_average": 8.6, "vote_count": 9420,
        "popularity": 99.0, "genre_ids": [878, 12, 18], "genres": ["Science Fiction", "Adventure", "Drama"],
        "runtime": 166, "tagline": "Long live the fighters.", "director": "Denis Villeneuve",
        "overview": "Paul Atreides unites with Chani and the Fremen on a path of revenge across Arrakis.",
        "trailer_key": "Way9Dexny3w", "trailer_name": "Dune: Part Two — Official Trailer",
        "cast": [{"id": 301, "name": "Timothée Chalamet", "character": "Paul Atreides"}, {"id": 302, "name": "Zendaya", "character": "Chani"}],
    },
    {
        "id": 900012, "title": "Oppenheimer", "original_title": "Oppenheimer", "language": "en",
        "status": "now_playing", "release_date": "2023-07-21", "vote_average": 8.5, "vote_count": 11200,
        "popularity": 95.0, "genre_ids": [18, 53], "genres": ["Drama", "Thriller"],
        "runtime": 180, "tagline": "The world forever changes.", "director": "Christopher Nolan",
        "overview": "The gripping story of J. Robert Oppenheimer and the race to build the atomic bomb.",
        "trailer_key": "uYPbbksJxIg", "trailer_name": "Oppenheimer — Official Trailer",
        "cast": [{"id": 304, "name": "Cillian Murphy", "character": "J. Robert Oppenheimer"}, {"id": 305, "name": "Emily Blunt", "character": "Kitty Oppenheimer"}],
    },
    {
        "id": 900013, "title": "The Batman", "original_title": "The Batman", "language": "en",
        "status": "now_playing", "release_date": "2022-03-04", "vote_average": 8.0, "vote_count": 10540,
        "popularity": 92.0, "genre_ids": [80, 28, 53], "genres": ["Crime", "Action", "Thriller"],
        "runtime": 176, "tagline": "Unmask the truth.", "director": "Matt Reeves",
        "overview": "Batman follows cryptic clues into Gotham's underworld when a killer targets the elite.",
        "trailer_key": "u34gHaRiBIU", "trailer_name": "The Batman — Official Main Trailer",
        "cast": [{"id": 307, "name": "Robert Pattinson", "character": "Batman"}, {"id": 308, "name": "Zoë Kravitz", "character": "Selina Kyle"}],
    },
    {
        "id": 900014, "title": "Interstellar", "original_title": "Interstellar", "language": "en",
        "status": "upcoming", "release_date": "2025-11-07", "vote_average": 8.7, "vote_count": 34500,
        "popularity": 96.0, "genre_ids": [878, 12, 18], "genres": ["Science Fiction", "Adventure", "Drama"],
        "runtime": 169, "tagline": "Anniversary IMAX Showcase.", "director": "Christopher Nolan",
        "overview": "Explorers journey beyond our galaxy through a wormhole to secure humanity's future.",
        "trailer_key": "zSWdZVtXT7E", "trailer_name": "Interstellar — Official Trailer",
        "cast": [{"id": 313, "name": "Matthew McConaughey", "character": "Joseph Cooper"}, {"id": 314, "name": "Anne Hathaway", "character": "Amelia Brand"}],
    },
    {
        "id": 900015, "title": "Avatar: The Way of Water", "original_title": "Avatar: The Way of Water", "language": "en",
        "status": "upcoming", "release_date": "2025-12-12", "vote_average": 7.9, "vote_count": 12300,
        "popularity": 93.0, "genre_ids": [878, 12, 28], "genres": ["Science Fiction", "Adventure", "Action"],
        "runtime": 192, "tagline": "Return to Pandora in 3D.", "director": "James Cameron",
        "overview": "Jake Sully and Neytiri protect their family among Pandora's oceanic reef clans.",
        "trailer_key": "o5F8MOz_IDw", "trailer_name": "Avatar: The Way of Water — Official Trailer",
        "cast": [{"id": 310, "name": "Sam Worthington", "character": "Jake Sully"}, {"id": 311, "name": "Zoe Saldaña", "character": "Neytiri"}],
    },
    {
        "id": 900016, "title": "Amaran", "original_title": "அமரன்", "language": "ta",
        "status": "now_playing", "release_date": "2024-10-31", "vote_average": 8.4, "vote_count": 3210,
        "popularity": 97.0, "genre_ids": [28, 18], "genres": ["Action", "Drama"],
        "runtime": 167, "tagline": "A tribute to unmatched courage.", "director": "Rajkumar Periasamy",
        "overview": "Inspired by the extraordinary life and sacrifice of Major Mukund Varadarajan.",
        "trailer_key": "hylIXfZeB4c", "trailer_name": "Amaran — Official Tamil Trailer",
        "cast": [{"id": 401, "name": "Sivakarthikeyan", "character": "Major Mukund"}, {"id": 402, "name": "Sai Pallavi", "character": "Indhu"}],
    },
    {
        "id": 900017, "title": "The Greatest of All Time", "original_title": "கோட்", "language": "ta",
        "status": "now_playing", "release_date": "2024-09-05", "vote_average": 7.5, "vote_count": 2890,
        "popularity": 91.0, "genre_ids": [28, 878, 53], "genres": ["Action", "Science Fiction", "Thriller"],
        "runtime": 183, "tagline": "One past, two legends.", "director": "Venkat Prabhu",
        "overview": "A former anti-terrorism squad leader returns when ghosts from an overseas mission resurface.",
        "trailer_key": "jxCRlebiebw", "trailer_name": "The GOAT — Official Tamil Trailer",
        "cast": [{"id": 404, "name": "Vijay", "character": "Gandhi / Jeevan"}, {"id": 405, "name": "Prashanth", "character": "Sunil"}],
    },
    {
        "id": 900018, "title": "Leo", "original_title": "லியோ", "language": "ta",
        "status": "now_playing", "release_date": "2023-10-19", "vote_average": 7.6, "vote_count": 3980,
        "popularity": 90.0, "genre_ids": [28, 80, 53], "genres": ["Action", "Crime", "Thriller"],
        "runtime": 164, "tagline": "Bloody sweet.", "director": "Lokesh Kanagaraj",
        "overview": "A quiet cafe owner draws deadly attention from a cartel convinced he is someone else.",
        "trailer_key": "Po3jStA673E", "trailer_name": "Leo — Official Tamil Trailer",
        "cast": [{"id": 407, "name": "Vijay", "character": "Parthiban / Leo Das"}, {"id": 408, "name": "Trisha Krishnan", "character": "Sathya"}],
    },
    {
        "id": 900019, "title": "Jailer", "original_title": "ஜெயிலர்", "language": "ta",
        "status": "upcoming", "release_date": "2025-11-28", "vote_average": 7.8, "vote_count": 3440,
        "popularity": 89.0, "genre_ids": [28, 80, 35], "genres": ["Action", "Crime", "Comedy"],
        "runtime": 168, "tagline": "Tiger ka hukum.", "director": "Nelson Dilipkumar",
        "overview": "A retired jailer unleashes his formidable past to protect his family from a ruthless syndicate.",
        "trailer_key": "zulsL0x1qhA", "trailer_name": "Jailer — Official Tamil Trailer",
        "cast": [{"id": 410, "name": "Rajinikanth", "character": "Muthuvel Pandian"}, {"id": 411, "name": "Vinayakan", "character": "Varman"}],
    },
    {
        "id": 900020, "title": "Vikram", "original_title": "விக்ரம்", "language": "ta",
        "status": "upcoming", "release_date": "2025-10-03", "vote_average": 8.3, "vote_count": 5120,
        "popularity": 93.0, "genre_ids": [28, 80, 53], "genres": ["Action", "Crime", "Thriller"],
        "runtime": 175, "tagline": "Once upon a time there lived a ghost.", "director": "Lokesh Kanagaraj",
        "overview": "A black-ops investigator uncovers a masked vigilante war while tracking a drug empire.",
        "trailer_key": "OKBMCL-frPU", "trailer_name": "Vikram — Official Tamil Trailer",
        "cast": [{"id": 413, "name": "Kamal Haasan", "character": "Karnan / Vikram"}, {"id": 414, "name": "Vijay Sethupathi", "character": "Santhanam"}],
    },
]

TMDB_BASE = "https://api.themoviedb.org/3"
TMDB_IMG_W500 = "https://image.tmdb.org/t/p/w500"
TMDB_IMG_W1280 = "https://image.tmdb.org/t/p/w1280"
TMDB_PROFILE_W185 = "https://image.tmdb.org/t/p/w185"

EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]{2,}$")
E164_RE = re.compile(r"^\+[1-9]\d{7,14}$")
IN10_RE = re.compile(r"^[6-9]\d{9}$")
SEAT_RE = re.compile(r"^([A-I])(\d{1,2})$")
SAFE_TMDB_PATH_RE = re.compile(r"^/[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp)$", re.IGNORECASE)
SAFE_YT_KEY_RE = re.compile(r"^[A-Za-z0-9_-]{6,20}$")


def normalize_phone(raw: str | None) -> str:
    if not raw:
        return ""
    cleaned = re.sub(r"[\s\-().]", "", raw.strip())
    if E164_RE.match(cleaned):
        return cleaned
    if IN10_RE.match(cleaned):
        return f"+91{cleaned}"
    if re.match(r"^91[6-9]\d{9}$", cleaned):
        return f"+{cleaned}"
    return ""


# ---------------------------------------------------------------------------
# Security: CSRF, HMAC Bearer Tokens, Safe CORS Headers
# ---------------------------------------------------------------------------
def get_csrf_token() -> str:
    if "csrf_token" not in session:
        session["csrf_token"] = secrets.token_urlsafe(32)
    return session["csrf_token"]


def verify_csrf() -> bool:
    expected = session.get("csrf_token") or ""
    provided = request.headers.get("X-CSRF-Token") or request.form.get("csrf_token") or ""
    if not expected or not provided:
        return False
    return hmac.compare_digest(expected, provided)


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(data: str) -> bytes:
    pad = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + pad)


def sign_auth_token(email: str, user_id: str) -> str:
    payload = {
        "uid": user_id,
        "email": email,
        "exp": int(time.time()) + TOKEN_TTL_SECONDS,
    }
    encoded = _b64url_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    sig = hmac.new(APP_SECRET_KEY.encode("utf-8"), encoded.encode("ascii"), hashlib.sha256).digest()
    return f"{encoded}.{_b64url_encode(sig)}"


def verify_auth_token(token: str) -> dict[str, Any] | None:
    parts = token.split(".")
    if len(parts) != 2:
        return None
    encoded, sig = parts
    expected = _b64url_encode(
        hmac.new(APP_SECRET_KEY.encode("utf-8"), encoded.encode("ascii"), hashlib.sha256).digest()
    )
    if not hmac.compare_digest(sig, expected):
        return None
    try:
        payload = json.loads(_b64url_decode(encoded).decode("utf-8"))
        if not payload.get("email") or int(payload.get("exp", 0)) < int(time.time()):
            return None
        return payload
    except Exception:
        return None


def _get_bearer_token() -> str | None:
    header = request.headers.get("Authorization", "")
    m = re.match(r"^Bearer\s+(.+)$", header, flags=re.IGNORECASE)
    return m.group(1).strip() if m else None


def _origin_allowed(origin: str) -> bool:
    if not origin:
        return False
    norm = origin.rstrip("/")
    if norm in ALLOWED_ORIGINS:
        return True
    # Allow same-host origin automatically
    if request.host_url and norm == request.host_url.rstrip("/"):
        return True
    return False


@app.before_request
def handle_cors_preflight():
    if request.method == "OPTIONS" and request.path.startswith("/api/"):
        resp = app.make_default_options_response()
        origin = request.headers.get("Origin", "")
        if _origin_allowed(origin):
            resp.headers["Access-Control-Allow-Origin"] = origin
            resp.headers["Access-Control-Allow-Credentials"] = "true"
            resp.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization, X-CSRF-Token"
            resp.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, PATCH, DELETE, OPTIONS"
            resp.headers["Vary"] = "Origin"
        return resp
    return None


@app.after_request
def add_security_and_cors_headers(response):
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["X-Frame-Options"] = "SAMEORIGIN"
    if request.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
        origin = request.headers.get("Origin", "")
        if _origin_allowed(origin):
            response.headers["Access-Control-Allow-Origin"] = origin
            response.headers["Access-Control-Allow-Credentials"] = "true"
            response.headers["Vary"] = "Origin"
    return response


# ---------------------------------------------------------------------------
# Unified Data Layer (DynamoDB OR SQLite Local Demo Mode)
# ---------------------------------------------------------------------------
def decimal_to_native(obj: Any) -> Any:
    if isinstance(obj, list):
        return [decimal_to_native(i) for i in obj]
    if isinstance(obj, dict):
        return {k: decimal_to_native(v) for k, v in obj.items()}
    if isinstance(obj, Decimal):
        return int(obj) if obj % 1 == 0 else float(obj)
    return obj


def to_dynamodb_decimal(value: float | int) -> Decimal:
    return Decimal(str(round(float(value), 2)))


def db_get_user(account_key: str) -> dict[str, Any] | None:
    if USE_DYNAMODB:
        resp = users_table.get_item(Key={"email": account_key})
        return resp.get("Item")
    with _local_conn(write=False) as conn:
        row = conn.execute("SELECT * FROM users WHERE email = ?", (account_key,)).fetchone()
        return dict(row) if row else None


def db_create_user(user_item: dict[str, Any]) -> bool:
    """Returns True if created, False if account already exists."""
    if USE_DYNAMODB:
        try:
            users_table.put_item(
                Item=user_item,
                ConditionExpression="attribute_not_exists(email)",
            )
            return True
        except ClientError as exc:
            if exc.response["Error"]["Code"] == "ConditionalCheckFailedException":
                return False
            raise
    try:
        with _local_conn(write=True) as conn:
            conn.execute(
                """
                INSERT INTO users (
                    email, user_id, name, contact_email, phone, password_hash,
                    created_at, sns_subscription_status, sns_subscription_message, sns_subscription_arn
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    user_item["email"],
                    user_item["user_id"],
                    user_item["name"],
                    user_item.get("contact_email", ""),
                    user_item.get("phone", ""),
                    user_item["password_hash"],
                    user_item["created_at"],
                    user_item.get("sns_subscription_status", ""),
                    user_item.get("sns_subscription_message", ""),
                    user_item.get("sns_subscription_arn", ""),
                ),
            )
        return True
    except sqlite3.IntegrityError:
        return False


def db_update_user_sns(email: str, sns_info: dict[str, str]) -> None:
    if USE_DYNAMODB:
        users_table.update_item(
            Key={"email": email},
            UpdateExpression="SET sns_subscription_status = :s, sns_subscription_message = :m, sns_subscription_arn = :a",
            ExpressionAttributeValues={
                ":s": sns_info["status"],
                ":m": sns_info["message"],
                ":a": sns_info.get("subscription_arn", ""),
            },
        )
        return
    with _local_conn(write=True) as conn:
        conn.execute(
            """
            UPDATE users
            SET sns_subscription_status = ?, sns_subscription_message = ?, sns_subscription_arn = ?
            WHERE email = ?
            """,
            (sns_info["status"], sns_info["message"], sns_info.get("subscription_arn", ""), email),
        )


def db_cache_movies(movies: list[dict[str, Any]], lang: str, status: str) -> None:
    if not movies:
        return
    now_iso = datetime.now(timezone.utc).isoformat()
    lang_status = f"{lang}#{status}"
    try:
        if USE_DYNAMODB:
            with movies_table.batch_writer() as batch:
                for m in movies[:20]:
                    pop_key = f"{int(m['popularity'] * 100):010d}#{m['id']}"
                    batch.put_item(
                        Item={
                            "movie_id": str(m["id"]),
                            "lang_status": lang_status,
                            "popularity_key": pop_key,
                            "title": m["title"],
                            "language": m["language"],
                            "language_label": m["language_label"],
                            "overview": m["overview"][:900],
                            "release_date": m["release_date"],
                            "vote_average": to_dynamodb_decimal(m["vote_average"]),
                            "vote_count": int(m["vote_count"]),
                            "popularity": to_dynamodb_decimal(m["popularity"]),
                            "poster_url": m["poster_url"] or "",
                            "backdrop_url": m["backdrop_url"] or "",
                            "genres": m["genres"],
                            "cached_at": now_iso,
                        }
                    )
        else:
            with _local_conn(write=True) as conn:
                for m in movies[:20]:
                    pop_key = f"{int(m['popularity'] * 100):010d}#{m['id']}"
                    conn.execute(
                        """
                        INSERT INTO movies (movie_id, lang_status, popularity_key, payload_json, cached_at)
                        VALUES (?, ?, ?, ?, ?)
                        ON CONFLICT(movie_id) DO UPDATE SET
                            lang_status = excluded.lang_status,
                            popularity_key = excluded.popularity_key,
                            payload_json = excluded.payload_json,
                            cached_at = excluded.cached_at
                        """,
                        (str(m["id"]), lang_status, pop_key, json.dumps(m), now_iso),
                    )
    except Exception as exc:
        logger.warning("Movie cache write skipped", extra={"extra_data": {"reason": str(exc)[:160]}})


def db_read_cached_movies(lang: str, status: str) -> list[dict[str, Any]]:
    lang_status = f"{lang}#{status}"
    try:
        if USE_DYNAMODB:
            resp = movies_table.query(
                IndexName="LanguageStatusIndex",
                KeyConditionExpression=Key("lang_status").eq(lang_status),
                ScanIndexForward=False,
                Limit=20,
            )
            items = decimal_to_native(resp.get("Items", []))
            return [
                {
                    "id": int(i["movie_id"]),
                    "title": i.get("title", "Untitled"),
                    "language": i.get("language", lang),
                    "language_label": i.get("language_label", LANGUAGE_LABELS.get(lang, lang)),
                    "overview": i.get("overview", ""),
                    "release_date": i.get("release_date", ""),
                    "vote_average": float(i.get("vote_average", 0)),
                    "vote_count": int(i.get("vote_count", 0)),
                    "popularity": float(i.get("popularity", 0)),
                    "poster_url": i.get("poster_url") or None,
                    "backdrop_url": i.get("backdrop_url") or None,
                    "genres": i.get("genres", []),
                }
                for i in items
            ]
        with _local_conn(write=False) as conn:
            rows = conn.execute(
                "SELECT payload_json FROM movies WHERE lang_status = ? ORDER BY popularity_key DESC LIMIT 20",
                (lang_status,),
            ).fetchall()
            return [json.loads(r["payload_json"]) for r in rows]
    except Exception:
        return []


def _lock_prefix(movie_id: str, theatre_id: str, show_date: str, show_time: str, screen_id: str = "") -> str:
    if screen_id:
        return f"LOCK#{movie_id}#{theatre_id}#{screen_id}#{show_date}#{show_time}#"
    return f"LOCK#{movie_id}#{theatre_id}#{show_date}#{show_time}#"


def db_get_booked_seats(movie_id: str, theatre_id: str, show_date: str, show_time: str, screen_id: str = "") -> list[str]:
    prefixes = [_lock_prefix(movie_id, theatre_id, show_date, show_time, screen_id)]
    if screen_id:
        # Check legacy lock keys written without screen_id too
        prefixes.append(_lock_prefix(movie_id, theatre_id, show_date, show_time, ""))
    booked: set[str] = set()
    seat_ids = [f"{r['row']}{s['number']}" for r in build_seat_rows() for s in r["seats"]]

    if USE_DYNAMODB:
        for pfx in prefixes:
            all_keys = [{"booking_id": {"S": f"{pfx}{sid}"}} for sid in seat_ids]
            for i in range(0, len(all_keys), 100):
                resp = dynamodb_client.batch_get_item(
                    RequestItems={
                        BOOKINGS_TABLE_NAME: {
                            "Keys": all_keys[i : i + 100],
                            "ProjectionExpression": "booking_id",
                        }
                    }
                )
                for item in resp.get("Responses", {}).get(BOOKINGS_TABLE_NAME, []):
                    booked.add(item["booking_id"]["S"].split("#")[-1])
        return sorted(booked)

    with _local_conn(write=False) as conn:
        for pfx in prefixes:
            rows = conn.execute(
                "SELECT lock_key FROM seat_locks WHERE lock_key LIKE ?",
                (f"{pfx}%",),
            ).fetchall()
            for r in rows:
                booked.add(r["lock_key"].split("#")[-1])
    return sorted(booked)


def db_create_booking_atomic(booking_record: dict[str, Any], lock_keys: list[str]) -> tuple[bool, list[str]]:
    """
    Atomically locks every requested seat and writes the booking record.
    Returns (True, []) on success, or (False, conflict_seats) if any seat is already locked.
    """
    booking_id = booking_record["booking_id"]
    user_email = booking_record["user_email"]
    created_at = booking_record["created_at"]

    if USE_DYNAMODB:
        transact_items = [
            {
                "Put": {
                    "TableName": BOOKINGS_TABLE_NAME,
                    "Item": {
                        "booking_id": {"S": lk},
                        "lock_owner_booking_id": {"S": booking_id},
                        "user_email": {"S": f"LOCK#{user_email}"},
                        "created_at": {"S": created_at},
                    },
                    "ConditionExpression": "attribute_not_exists(booking_id)",
                }
            }
            for lk in lock_keys
        ]
        transact_items.append(
            {
                "Put": {
                    "TableName": BOOKINGS_TABLE_NAME,
                    "Item": {
                        "booking_id": {"S": booking_id},
                        "user_email": {"S": user_email},
                        "contact_email": {"S": booking_record.get("contact_email", "")},
                        "user_phone": {"S": booking_record.get("user_phone", "")},
                        "user_name": {"S": booking_record["user_name"]},
                        "movie_id": {"S": str(booking_record["movie_id"])},
                        "movie_title": {"S": booking_record["movie_title"]},
                        "language": {"S": booking_record["language"]},
                        "language_label": {"S": booking_record["language_label"]},
                        "poster_url": {"S": booking_record.get("poster_url") or ""},
                        "backdrop_url": {"S": booking_record.get("backdrop_url") or ""},
                        "city": {"S": booking_record["city"]},
                        "theatre_id": {"S": booking_record["theatre_id"]},
                        "theatre_name": {"S": booking_record["theatre_name"]},
                        "screen_id": {"S": booking_record.get("screen_id", "")},
                        "screen_label": {"S": booking_record["screen_label"]},
                        "show_date": {"S": booking_record["show_date"]},
                        "show_time": {"S": booking_record["show_time"]},
                        "seats": {
                            "L": [
                                {
                                    "M": {
                                        "id": {"S": s["id"]},
                                        "tier": {"S": s["tier"]},
                                        "price": {"N": str(s["price"])},
                                    }
                                }
                                for s in booking_record["seats"]
                            ]
                        },
                        "lock_keys": {"L": [{"S": lk} for lk in lock_keys]},
                        "subtotal": {"N": str(booking_record["subtotal"])},
                        "convenience_fee": {"N": str(booking_record["convenience_fee"])},
                        "gst": {"N": str(booking_record["gst"])},
                        "total": {"N": str(booking_record["total"])},
                        "payment_method": {"S": booking_record["payment_method"]},
                        "payment_ref": {"S": booking_record["payment_ref"]},
                        "created_at": {"S": created_at},
                        "qr_payload": {"S": booking_record["qr_payload"]},
                        "email_status": {"S": booking_record["email_status"]},
                        "email_message": {"S": booking_record["email_message"]},
                    },
                    "ConditionExpression": "attribute_not_exists(booking_id)",
                }
            }
        )
        try:
            dynamodb_client.transact_write_items(TransactItems=transact_items)
            return True, []
        except ClientError as exc:
            if exc.response["Error"]["Code"] == "TransactionCanceledException":
                conflicts = [lk.split("#")[-1] for lk in lock_keys]
                return False, conflicts
            raise

    with _local_conn(write=True) as conn:
        placeholders = ",".join("?" for _ in lock_keys)
        existing = conn.execute(
            f"SELECT lock_key FROM seat_locks WHERE lock_key IN ({placeholders})",
            lock_keys,
        ).fetchall()
        if existing:
            return False, sorted({r["lock_key"].split("#")[-1] for r in existing})
        for lk in lock_keys:
            conn.execute(
                "INSERT INTO seat_locks (lock_key, booking_id, user_email, created_at) VALUES (?, ?, ?, ?)",
                (lk, booking_id, user_email, created_at),
            )
        conn.execute(
            "INSERT INTO bookings (booking_id, user_email, created_at, payload_json) VALUES (?, ?, ?, ?)",
            (booking_id, user_email, created_at, json.dumps({**booking_record, "lock_keys": lock_keys})),
        )
    return True, []


def db_update_booking_notification(booking_id: str, email_res: dict[str, str]) -> None:
    if USE_DYNAMODB:
        bookings_table.update_item(
            Key={"booking_id": booking_id},
            UpdateExpression="SET email_status = :s, email_message = :m, sns_message_id = :id",
            ExpressionAttributeValues={
                ":s": email_res["status"],
                ":m": email_res["message"],
                ":id": email_res.get("message_id", ""),
            },
        )
        return
    with _local_conn(write=True) as conn:
        row = conn.execute("SELECT payload_json FROM bookings WHERE booking_id = ?", (booking_id,)).fetchone()
        if row:
            rec = json.loads(row["payload_json"])
            rec["email_status"] = email_res["status"]
            rec["email_message"] = email_res["message"]
            rec["sns_message_id"] = email_res.get("message_id", "")
            conn.execute(
                "UPDATE bookings SET payload_json = ? WHERE booking_id = ?",
                (json.dumps(rec), booking_id),
            )


def db_get_booking(booking_id: str) -> dict[str, Any] | None:
    if USE_DYNAMODB:
        item = bookings_table.get_item(Key={"booking_id": booking_id}).get("Item")
        return decimal_to_native(item) if item else None
    with _local_conn(write=False) as conn:
        row = conn.execute("SELECT payload_json FROM bookings WHERE booking_id = ?", (booking_id,)).fetchone()
        return json.loads(row["payload_json"]) if row else None


def db_list_user_bookings(user_email: str) -> list[dict[str, Any]]:
    if USE_DYNAMODB:
        resp = bookings_table.query(
            IndexName="UserBookingsIndex",
            KeyConditionExpression=Key("user_email").eq(user_email),
            ScanIndexForward=False,
        )
        return [decimal_to_native(raw) for raw in resp.get("Items", [])]
    with _local_conn(write=False) as conn:
        rows = conn.execute(
            "SELECT payload_json FROM bookings WHERE user_email = ? ORDER BY created_at DESC",
            (user_email,),
        ).fetchall()
        return [json.loads(r["payload_json"]) for r in rows]


def db_delete_booking(booking_id: str, user_email: str) -> list[str] | None:
    """Deletes booking and releases its seat locks. Returns released seat IDs or None if not found."""
    booking = db_get_booking(booking_id)
    if not booking or booking.get("user_email") != user_email:
        return None
    released = [s["id"] for s in booking.get("seats", []) if isinstance(s, dict) and s.get("id")]
    lock_keys: list[str] = booking.get("lock_keys") or [
        f"{_lock_prefix(str(booking.get('movie_id', '')), str(booking.get('theatre_id', '')), str(booking.get('show_date', '')), str(booking.get('show_time', '')), str(booking.get('screen_id', '')))}{sid}"
        for sid in released
    ]

    if USE_DYNAMODB:
        transact_items = [
            {"Delete": {"TableName": BOOKINGS_TABLE_NAME, "Key": {"booking_id": {"S": booking_id}}}},
        ]
        for lk in lock_keys:
            transact_items.append({"Delete": {"TableName": BOOKINGS_TABLE_NAME, "Key": {"booking_id": {"S": lk}}}})
        dynamodb_client.transact_write_items(TransactItems=transact_items)
        return released

    with _local_conn(write=True) as conn:
        conn.execute("DELETE FROM seat_locks WHERE booking_id = ?", (booking_id,))
        conn.execute("DELETE FROM bookings WHERE booking_id = ? AND user_email = ?", (booking_id, user_email))
    return released


# ---------------------------------------------------------------------------
# User & Formatting Helpers
# ---------------------------------------------------------------------------
def current_user() -> dict[str, Any] | None:
    # 1. Bearer token auth (used by React SPA / API clients)
    bearer = _get_bearer_token()
    if bearer:
        payload = verify_auth_token(bearer)
        if not payload:
            return None
        try:
            return db_get_user(payload["email"])
        except Exception:
            return None

    # 2. HttpOnly Flask session cookie (used by Jinja2 HTML templates)
    email = session.get("user_email")
    if not email:
        return None
    try:
        item = db_get_user(email)
        if not item:
            session.pop("user_email", None)
            return None
        return item
    except Exception:
        return {
            "email": email,
            "user_id": session.get("user_id", ""),
            "name": session.get("user_name", "Guest"),
            "sns_subscription_status": session.get("sns_status", "unknown"),
            "sns_subscription_message": session.get("sns_message", ""),
        }


def sanitize_user_for_api(u: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": u.get("user_id", ""),
        "name": u.get("name", "Guest"),
        "email": u.get("contact_email") or (u.get("email", "") if "@" in str(u.get("email", "")) else ""),
        "phone": u.get("phone", ""),
        "createdAt": u.get("created_at", ""),
        "snsSubscription": {
            "status": u.get("sns_subscription_status", "missing_secrets"),
            "message": u.get("sns_subscription_message", ""),
            "subscriptionArn": u.get("sns_subscription_arn", ""),
        },
    }


def serialize_booking_for_api(b: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": b.get("booking_id", ""),
        "userId": b.get("user_email", ""),
        "userName": b.get("user_name", ""),
        "userEmail": b.get("contact_email") or (b.get("user_email", "") if "@" in str(b.get("user_email", "")) else ""),
        "userPhone": b.get("user_phone", ""),
        "movieId": int(b.get("movie_id", 0)) if str(b.get("movie_id", "")).isdigit() else 0,
        "movieTitle": b.get("movie_title", ""),
        "language": b.get("language", "en"),
        "languageLabel": b.get("language_label", "English"),
        "posterUrl": b.get("poster_url") or None,
        "backdropUrl": b.get("backdrop_url") or None,
        "city": b.get("city", ""),
        "theatreId": b.get("theatre_id", ""),
        "theatreName": b.get("theatre_name", ""),
        "screenId": b.get("screen_id") or "",
        "screenLabel": b.get("screen_label", ""),
        "date": b.get("show_date", ""),
        "time": b.get("show_time", ""),
        "seats": b.get("seats", []),
        "subtotal": float(b.get("subtotal", 0)),
        "convenienceFee": float(b.get("convenience_fee", 0)),
        "gst": float(b.get("gst", 0)),
        "total": float(b.get("total", 0)),
        "paymentMethod": b.get("payment_method", "Demo UPI"),
        "paymentRef": b.get("payment_ref", ""),
        "createdAt": b.get("created_at", ""),
        "qrPayload": b.get("qr_payload", ""),
        "emailNotification": {
            "status": b.get("email_status", "missing_secrets"),
            "message": b.get("email_message", ""),
            "messageId": b.get("sns_message_id", ""),
        },
    }


def format_inr(amount: float | int | Decimal) -> str:
    num = float(amount)
    return f"₹{int(num):,}" if num.is_integer() else f"₹{num:,.2f}"


def make_qr_data_url(payload: str) -> str:
    qr = qrcode.QRCode(version=1, box_size=5, border=1)
    qr.add_data(payload)
    qr.make(fit=True)
    img = qr.make_image(fill_color="#0b0614", back_color="#f8f5ff")
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return f"data:image/png;base64,{base64.b64encode(buf.getvalue()).decode('ascii')}"


@app.context_processor
def inject_globals() -> dict[str, Any]:
    u = current_user()
    safe_user = None
    if u:
        safe_user = {
            "name": u.get("name", "Guest"),
            "email": u.get("email", ""),
            "sns_status": u.get("sns_subscription_status", ""),
            "sns_message": u.get("sns_subscription_message", ""),
        }
    return {
        "csrf_token": get_csrf_token(),
        "current_user": safe_user,
        "format_inr": format_inr,
        "cities": CITIES,
        "language_tabs": [
            {"code": c, "label": LANGUAGE_LABELS[c], "native": LANGUAGE_NATIVE[c]}
            for c in ("te", "hi", "en", "ta")
        ],
        "tmdb_configured": bool(TMDB_API_KEY),
        "sns_configured": bool(SNS_TOPIC_ARN) and USE_DYNAMODB,
        "storage_mode": STORAGE_MODE,
    }


# ---------------------------------------------------------------------------
# Theatres, Dates & Authoritative Seat Pricing
# ---------------------------------------------------------------------------
def get_theatres_for_city(city: str) -> list[dict[str, Any]]:
    safe_city = city if city in CITIES else CITIES[0]
    slug = re.sub(r"[^a-z0-9]+", "-", safe_city.lower()).strip("-")
    suffix = "NCR" if safe_city == "Delhi NCR" else safe_city
    return [
        {
            **tpl,
            "id": f"{slug}-{tpl['template_id']}",
            "city": safe_city,
            "name": f"{tpl['name']} · {suffix}",
            "screenLabel": tpl["screen_label"],
            "startingPrice": PRICING["Silver"],
            "availableLanguages": ["Telugu", "Hindi", "English", "Tamil"],
        }
        for tpl in THEATRE_TEMPLATES
    ]


def get_upcoming_dates() -> list[dict[str, str]]:
    out = []
    today = datetime.now(timezone.utc).date()
    for i in range(7):
        d = today + timedelta(days=i)
        day_name = "Today" if i == 0 else "Tomorrow" if i == 1 else d.strftime("%a")
        out.append(
            {
                "value": d.isoformat(),
                "day_name": day_name,
                "dayName": day_name,
                "date_num": d.strftime("%b %d"),
                "dateNum": d.strftime("%b %d"),
                "label": f"{day_name}, {d.strftime('%b %d')}",
            }
        )
    return out


def get_seat_tier_and_price(seat_id: str) -> tuple[str, int] | None:
    m = SEAT_RE.match(seat_id.strip().upper())
    if not m:
        return None
    row, num = m.group(1), int(m.group(2))
    if row in ("A", "B", "C") and 1 <= num <= 10:
        return ("Silver", PRICING["Silver"])
    if row in ("D", "E", "F", "G") and 1 <= num <= 10:
        return ("Gold", PRICING["Gold"])
    if row in ("H", "I") and 1 <= num <= 8:
        return ("Recliner", PRICING["Recliner"])
    return None


def build_seat_rows() -> list[dict[str, Any]]:
    layout = [
        ("A", "Silver", 10),
        ("B", "Silver", 10),
        ("C", "Silver", 10),
        ("D", "Gold", 10),
        ("E", "Gold", 10),
        ("F", "Gold", 10),
        ("G", "Gold", 10),
        ("H", "Recliner", 8),
        ("I", "Recliner", 8),
    ]
    rows = []
    for row_letter, tier, count in layout:
        mid = count // 2
        price = PRICING[tier]
        seats = [
            {"id": f"{row_letter}{i}", "number": i, "tier": tier, "price": price, "aisle_after": i == mid}
            for i in range(1, count + 1)
        ]
        rows.append({"row": row_letter, "tier": tier, "price": price, "seats": seats})
    return rows


# ---------------------------------------------------------------------------
# Amazon SNS Helpers (real AWS in dynamodb mode; simulated in local demo mode)
# ---------------------------------------------------------------------------
def subscribe_user_to_sns(email: str) -> dict[str, str]:
    if not USE_DYNAMODB:
        return {
            "status": "sent",
            "message": f"[Local Demo] Notification channel simulated for {email}. Set STORAGE_MODE=dynamodb on EC2 with SNS_TOPIC_ARN for live AWS emails.",
        }
    if not SNS_TOPIC_ARN:
        return {
            "status": "missing_secrets",
            "message": "SNS_TOPIC_ARN is not configured yet. Your account is ready to book tickets.",
        }
    try:
        resp = sns_client.subscribe(
            TopicArn=SNS_TOPIC_ARN,
            Protocol="email",
            Endpoint=email,
            Attributes={"FilterPolicy": json.dumps({"email": [email]})},
            ReturnSubscriptionArn=True,
        )
        logger.info("SNS subscription requested", extra={"extra_data": {"email": email}})
        return {
            "status": "subscribed_pending_confirmation",
            "subscription_arn": resp.get("SubscriptionArn", ""),
            "message": f"We sent an AWS confirmation email to {email}. Click the confirmation link so you receive your Movie Magic tickets.",
        }
    except (ClientError, BotoCoreError) as exc:
        logger.error("SNS subscribe failed", extra={"extra_data": {"error": str(exc)[:240]}})
        return {"status": "failed", "message": f"SNS subscription failed: {exc}"}


def publish_booking_to_sns(booking: dict[str, Any]) -> dict[str, str]:
    seat_summary = ", ".join(f"{s['id']} ({s['tier']})" for s in booking["seats"])
    if not USE_DYNAMODB:
        demo_id = f"demo-{secrets.token_hex(4)}"
        logger.info(
            "Local demo ticket notification simulated",
            extra={"extra_data": {"booking_id": booking["booking_id"], "seats": seat_summary, "message_id": demo_id}},
        )
        return {
            "status": "sent",
            "message_id": demo_id,
            "message": f"[Local Demo] Ticket notification logged locally (no AWS SNS call in STORAGE_MODE=local).",
        }

    # Live AWS SNS: try direct SMS if phone exists, and always publish to SNS_TOPIC_ARN when set
    sms_res: dict[str, str] | None = None
    if booking.get("user_phone"):
        phone = booking["user_phone"]
        sms_text = (
            f"Movie Magic Confirmed! ID: {booking['booking_id']} | "
            f"{booking['movie_title']} ({booking['language_label']}) | "
            f"{booking['theatre_name']} | {booking['show_date']} {booking['show_time']} | "
            f"Seats: {', '.join(s['id'] for s in booking['seats'])} | Paid: INR {float(booking['total']):.0f}"
        )
        try:
            resp = sns_client.publish(
                PhoneNumber=phone,
                Message=sms_text,
                MessageAttributes={"AWS.SNS.SMS.SMSType": {"DataType": "String", "StringValue": "Transactional"}},
            )
            sms_res = {"status": "sent", "message_id": resp.get("MessageId", ""), "message": f"Ticket SMS sent via Amazon SNS to {phone}."}
        except (ClientError, BotoCoreError) as exc:
            logger.error("SNS SMS publish failed", extra={"extra_data": {"booking_id": booking["booking_id"], "error": str(exc)[:240]}})
            sms_res = {"status": "failed", "message": f"Booking confirmed, but SMS to {phone} failed: {exc}"}

    email_target = booking.get("contact_email") or (booking["user_email"] if "@" in booking.get("user_email", "") else "")
    if not SNS_TOPIC_ARN:
        return sms_res or {"status": "missing_secrets", "message": "Booking saved, but SNS_TOPIC_ARN is not configured."}

    body = "\n".join(
        [
            "MOVIE MAGIC — MIDNIGHT PREMIERE E-TICKET",
            "----------------------------------------",
            f"Booking ID : {booking['booking_id']}",
            f"Guest      : {booking['user_name']}",
            f"Movie      : {booking['movie_title']}",
            f"Language   : {booking['language_label']}",
            f"City       : {booking['city']}",
            f"Theatre    : {booking['theatre_name']} ({booking['screen_label']})",
            f"Date       : {booking['show_date']}",
            f"Showtime   : {booking['show_time']}",
            f"Seats      : {seat_summary}",
            f"Total Paid : INR {float(booking['total']):.2f}",
            f"Payment Ref: {booking['payment_ref']}",
            "",
            "Show the QR code in My Bookings at the cinema entrance.",
        ]
    )
    subject = f"Movie Magic Ticket {booking['booking_id']} - {booking['movie_title']}"[:99]
    attrs = {"email": {"DataType": "String", "StringValue": email_target}} if email_target else {}
    try:
        resp = sns_client.publish(
            TopicArn=SNS_TOPIC_ARN,
            Subject=subject,
            Message=body,
            MessageAttributes=attrs,
        )
        msg_id = resp.get("MessageId", "")
        logger.info("SNS notification published", extra={"extra_data": {"booking_id": booking["booking_id"], "message_id": msg_id}})
        if sms_res and sms_res["status"] == "sent":
            return {"status": "sent", "message_id": msg_id or sms_res.get("message_id", ""), "message": f"Ticket SMS sent and SNS topic notification published ({msg_id})."}
        return {"status": "sent", "message_id": msg_id, "message": "Published to Amazon SNS topic for ticket notification."}
    except (ClientError, BotoCoreError) as exc:
        logger.error("SNS publish failed", extra={"extra_data": {"booking_id": booking["booking_id"], "error": str(exc)[:240]}})
        return sms_res if (sms_res and sms_res["status"] == "sent") else {"status": "failed", "message": f"Booking confirmed, but SNS notification failed: {exc}"}


# ---------------------------------------------------------------------------
# TMDB Client + Curated Local Fallback Movies
# ---------------------------------------------------------------------------
_GENRE_CACHE: dict[int, str] = {}


def _is_bearer_token(key: str) -> bool:
    return key.startswith("eyJ") and len(key.split(".")) == 3


def tmdb_get(endpoint: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
    if not TMDB_API_KEY:
        raise RuntimeError("TMDB_API_KEY_MISSING")
    req_params = dict(params or {})
    headers = {"Accept": "application/json"}
    if _is_bearer_token(TMDB_API_KEY):
        headers["Authorization"] = f"Bearer {TMDB_API_KEY}"
    else:
        req_params["api_key"] = TMDB_API_KEY
    resp = requests.get(f"{TMDB_BASE}{endpoint}", params=req_params, headers=headers, timeout=8)
    resp.raise_for_status()
    return resp.json()


def get_genre_map() -> dict[int, str]:
    global _GENRE_CACHE
    if _GENRE_CACHE or not TMDB_API_KEY:
        return _GENRE_CACHE
    try:
        data = tmdb_get("/genre/movie/list", {"language": "en-US"})
        _GENRE_CACHE = {int(g["id"]): str(g["name"]) for g in data.get("genres", [])}
    except Exception:
        pass
    return _GENRE_CACHE


def safe_tmdb_img(base: str, file_path: str | None) -> str | None:
    if not file_path or not isinstance(file_path, str):
        return None
    return f"{base}{file_path}" if SAFE_TMDB_PATH_RE.match(file_path) else None


def map_tmdb_movie(raw: dict[str, Any], fallback_lang: str, genre_map: dict[int, str]) -> dict[str, Any]:
    raw_lang = str(raw.get("original_language") or fallback_lang)
    lang = raw_lang if raw_lang in VALID_LANGUAGES else fallback_lang
    genre_ids = raw.get("genre_ids") or [g["id"] for g in raw.get("genres", []) if "id" in g]
    genres = [g["name"] for g in raw.get("genres", []) if "name" in g] or [
        genre_map[int(gid)] for gid in genre_ids if int(gid) in genre_map
    ]
    poster = safe_tmdb_img(TMDB_IMG_W500, raw.get("poster_path"))
    backdrop = safe_tmdb_img(TMDB_IMG_W1280, raw.get("backdrop_path"))
    return {
        "id": int(raw["id"]),
        "title": str(raw.get("title") or raw.get("original_title") or "Untitled Film"),
        "originalTitle": str(raw.get("original_title") or raw.get("title") or "Untitled Film"),
        "language": lang,
        "language_label": LANGUAGE_LABELS.get(lang, lang.upper()),
        "languageLabel": LANGUAGE_LABELS.get(lang, lang.upper()),
        "overview": str(raw.get("overview") or "No synopsis is currently available for this release."),
        "release_date": str(raw.get("release_date") or ""),
        "releaseDate": str(raw.get("release_date") or ""),
        "vote_average": round(float(raw.get("vote_average") or 0), 1),
        "voteAverage": round(float(raw.get("vote_average") or 0), 1),
        "vote_count": int(raw.get("vote_count") or 0),
        "voteCount": int(raw.get("vote_count") or 0),
        "popularity": float(raw.get("popularity") or 0),
        "poster_url": poster,
        "posterUrl": poster,
        "backdrop_url": backdrop,
        "backdropUrl": backdrop,
        "genreIds": genre_ids,
        "genres": genres,
        "adult": bool(raw.get("adult", False)),
    }


def _fallback_movie_item(m: dict[str, Any]) -> dict[str, Any]:
    art = f"https://i.ytimg.com/vi/{m['trailer_key']}/hqdefault.jpg"
    return {
        "id": m["id"],
        "title": m["title"],
        "originalTitle": m["original_title"],
        "language": m["language"],
        "language_label": LANGUAGE_LABELS[m["language"]],
        "languageLabel": LANGUAGE_LABELS[m["language"]],
        "overview": m["overview"],
        "release_date": m["release_date"],
        "releaseDate": m["release_date"],
        "vote_average": m["vote_average"],
        "voteAverage": m["vote_average"],
        "vote_count": m["vote_count"],
        "voteCount": m["vote_count"],
        "popularity": m["popularity"],
        "poster_url": art,
        "posterUrl": art,
        "backdrop_url": art,
        "backdropUrl": art,
        "genreIds": m["genre_ids"],
        "genres": m["genres"],
        "adult": False,
    }


def query_fallback_movies(lang: str, status: str, query: str, genre_id: str) -> list[dict[str, Any]]:
    pool = list(CURATED_FALLBACK_MOVIES)
    q = query.lower().strip()
    if q:
        alias = {"telugu": "te", "hindi": "hi", "english": "en", "tamil": "ta"}
        if q in alias:
            pool = [m for m in pool if m["language"] == alias[q]]
        else:
            pool = [
                m
                for m in pool
                if q in m["title"].lower()
                or q in m["original_title"].lower()
                or q in m["director"].lower()
                or any(q in g.lower() for g in m["genres"])
                or q in LANGUAGE_LABELS[m["language"]].lower()
            ]
    else:
        pool = [m for m in pool if m["language"] == lang and m["status"] == status]

    if genre_id.isdigit():
        gid = int(genre_id)
        filtered = [m for m in pool if gid in m["genre_ids"]]
        if not filtered and not q:
            filtered = [m for m in CURATED_FALLBACK_MOVIES if m["language"] == lang and gid in m["genre_ids"]]
        pool = filtered
    return [_fallback_movie_item(m) for m in pool]


def _normalize_movie_for_api(m: dict[str, Any]) -> dict[str, Any]:
    lang = m.get("language", "en")
    return {
        "id": int(m.get("id", 0)),
        "title": m.get("title", "Untitled"),
        "originalTitle": m.get("originalTitle") or m.get("title", "Untitled"),
        "language": lang,
        "language_label": m.get("language_label") or LANGUAGE_LABELS.get(lang, lang),
        "languageLabel": m.get("languageLabel") or m.get("language_label") or LANGUAGE_LABELS.get(lang, lang),
        "overview": m.get("overview", ""),
        "release_date": m.get("release_date") or m.get("releaseDate", ""),
        "releaseDate": m.get("releaseDate") or m.get("release_date", ""),
        "vote_average": float(m.get("vote_average") or m.get("voteAverage") or 0),
        "voteAverage": float(m.get("voteAverage") or m.get("vote_average") or 0),
        "vote_count": int(m.get("vote_count") or m.get("voteCount") or 0),
        "voteCount": int(m.get("voteCount") or m.get("vote_count") or 0),
        "popularity": float(m.get("popularity") or 0),
        "poster_url": m.get("poster_url") or m.get("posterUrl"),
        "posterUrl": m.get("posterUrl") or m.get("poster_url"),
        "backdrop_url": m.get("backdrop_url") or m.get("backdropUrl"),
        "backdropUrl": m.get("backdropUrl") or m.get("backdrop_url"),
        "genreIds": m.get("genreIds", []),
        "genres": m.get("genres", []),
        "adult": False,
    }


# ---------------------------------------------------------------------------
# Health & Config Routes
# ---------------------------------------------------------------------------
@app.route("/health")
@app.route("/api/health")
def health():
    return jsonify(
        {
            "status": "ok",
            "storageMode": STORAGE_MODE,
            "region": AWS_REGION,
            "tables": {
                "users": USERS_TABLE_NAME,
                "movies": MOVIES_TABLE_NAME,
                "bookings": BOOKINGS_TABLE_NAME,
            },
            "tmdbConfigured": bool(TMDB_API_KEY),
            "tmdb_configured": bool(TMDB_API_KEY),
            "snsConfigured": bool(SNS_TOPIC_ARN) and USE_DYNAMODB,
        }
    )


@app.route("/api/config/status")
def api_config_status():
    missing_aws: list[str] = []
    if USE_DYNAMODB and not SNS_TOPIC_ARN:
        missing_aws.append("SNS_TOPIC_ARN")
    return jsonify(
        {
            "storageMode": STORAGE_MODE,
            "tmdbConfigured": bool(TMDB_API_KEY),
            "snsConfigured": bool(SNS_TOPIC_ARN) and USE_DYNAMODB,
            "snsRegion": AWS_REGION if USE_DYNAMODB else None,
            "missingAwsVars": missing_aws,
        }
    )


# ---------------------------------------------------------------------------
# HTML Page Routes (Preserved for Jinja2 Frontend)
# ---------------------------------------------------------------------------
@app.route("/")
def index():
    lang = request.args.get("lang", "te").lower()
    if lang not in VALID_LANGUAGES:
        lang = "te"
    status = "upcoming" if request.args.get("status") == "upcoming" else "now_playing"
    city = request.args.get("city", CITIES[0])
    if city not in CITIES:
        city = CITIES[0]
    return render_template("index.html", active_lang=lang, active_status=status, active_city=city)


@app.route("/auth", methods=["GET", "POST"])
def auth_page():
    mode = request.args.get("mode", "login")
    if mode not in ("login", "register"):
        mode = "login"
    error = None
    notice = None

    if request.method == "POST":
        if not verify_csrf():
            abort(400, "Invalid CSRF token.")
        mode = request.form.get("mode", "login")
        password = request.form.get("password", "")

        if mode == "register":
            name = request.form.get("name", "").strip()
            raw_phone = request.form.get("phone", "").strip()
            phone = normalize_phone(raw_phone)
            email = request.form.get("email", "").strip().lower()

            if len(name) < 2 or len(name) > 80:
                error = "Please enter your full name (2–80 characters)."
            elif not raw_phone and not email:
                error = "Please enter a mobile number or an email address."
            elif raw_phone and not phone:
                error = "Enter a valid 10-digit mobile number (or E.164 like +919876543210)."
            elif email and not EMAIL_RE.match(email):
                error = "Please enter a valid email address."
            elif len(password) < 6 or len(password) > 128:
                error = "Password must be at least 6 characters."
            else:
                account_key = phone if (phone and not email) else email
                sns_info = (
                    subscribe_user_to_sns(email)
                    if email
                    else {"status": "sent", "message": f"Mobile number {phone} registered for ticket SMS alerts."}
                )
                now_iso = datetime.now(timezone.utc).isoformat()
                user_item = {
                    "email": account_key,
                    "contact_email": email,
                    "phone": phone,
                    "user_id": f"usr_{secrets.token_hex(6)}",
                    "name": name,
                    "password_hash": generate_password_hash(password, method="scrypt"),
                    "created_at": now_iso,
                    "sns_subscription_status": sns_info["status"],
                    "sns_subscription_message": sns_info["message"],
                    "sns_subscription_arn": sns_info.get("subscription_arn", ""),
                }
                try:
                    created = db_create_user(user_item)
                    if not created:
                        error = "An account with this mobile number or email already exists. Please sign in."
                    else:
                        session.permanent = True
                        session["user_email"] = account_key
                        session["user_id"] = user_item["user_id"]
                        session["user_name"] = name
                        session["sns_status"] = sns_info["status"]
                        session["sns_message"] = sns_info["message"]
                        notice = sns_info
                except (ClientError, BotoCoreError) as exc:
                    logger.error("Register failed", extra={"extra_data": {"error": str(exc)[:200]}})
                    error = "Could not reach DynamoDB right now. Check EC2 IAM role permissions."
        else:
            identifier = request.form.get("identifier", "").strip() or request.form.get("email", "").strip()
            if not identifier or not password:
                error = "Please enter your mobile number/email and password."
            else:
                lookup_key = normalize_phone(identifier) if not EMAIL_RE.match(identifier.lower()) else identifier.lower()
                lookup_key = lookup_key or identifier.lower()
                try:
                    user = db_get_user(lookup_key)
                    if not user or not check_password_hash(user["password_hash"], password):
                        error = "Invalid mobile number/email or password."
                    else:
                        session.permanent = True
                        session["user_email"] = user["email"]
                        session["user_id"] = user.get("user_id", "")
                        session["user_name"] = user["name"]
                        session["sns_status"] = user.get("sns_subscription_status", "")
                        session["sns_message"] = user.get("sns_subscription_message", "")
                        next_url = request.args.get("next", "")
                        if next_url.startswith("/") and not next_url.startswith("//"):
                            return redirect(next_url)
                        return redirect(url_for("index"))
                except (ClientError, BotoCoreError) as exc:
                    logger.error("Login failed", extra={"extra_data": {"error": str(exc)[:200]}})
                    error = "Could not sign in right now. Verify DynamoDB table access."

    return render_template("auth.html", mode=mode, error=error, notice=notice)


@app.route("/logout", methods=["POST"])
def logout():
    if not verify_csrf():
        abort(400, "Invalid CSRF token.")
    session.clear()
    return redirect(url_for("index"))


@app.route("/book/<int:movie_id>")
def booking_page(movie_id: int):
    city = request.args.get("city", CITIES[0])
    if city not in CITIES:
        city = CITIES[0]
    movie_title = request.args.get("title", "").strip()
    lang = request.args.get("lang", "en").lower()
    if lang not in VALID_LANGUAGES:
        lang = "en"

    movie: dict[str, Any] = {
        "id": movie_id,
        "title": movie_title or f"Movie #{movie_id}",
        "language": lang,
        "language_label": LANGUAGE_LABELS[lang],
        "poster_url": None,
        "backdrop_url": None,
        "genres": [],
    }
    fallback_hit = next((m for m in CURATED_FALLBACK_MOVIES if m["id"] == movie_id), None)
    if fallback_hit:
        movie = _fallback_movie_item(fallback_hit)
    elif TMDB_API_KEY:
        try:
            raw = tmdb_get(f"/movie/{movie_id}", {"language": "en-US"})
            movie = map_tmdb_movie(raw, lang, get_genre_map())
        except Exception:
            pass
    elif USE_DYNAMODB:
        try:
            item = movies_table.get_item(Key={"movie_id": str(movie_id)}).get("Item")
            if item:
                movie = {
                    "id": movie_id,
                    "title": item.get("title", movie["title"]),
                    "language": item.get("language", lang),
                    "language_label": item.get("language_label", LANGUAGE_LABELS[lang]),
                    "poster_url": item.get("poster_url") or None,
                    "backdrop_url": item.get("backdrop_url") or None,
                    "genres": item.get("genres", []),
                }
        except Exception:
            pass

    return render_template(
        "booking.html",
        movie=movie,
        active_city=city,
        theatres=get_theatres_for_city(city),
        dates=get_upcoming_dates(),
        seat_rows=build_seat_rows(),
        pricing=PRICING,
    )


@app.route("/ticket/<booking_id>")
def ticket_page(booking_id: str):
    user = current_user()
    if not user:
        return redirect(url_for("auth_page", next=request.path))
    if not booking_id.startswith("MM-"):
        abort(404)
    try:
        booking = db_get_booking(booking_id)
    except (ClientError, BotoCoreError):
        abort(503)
    if not booking or booking.get("user_email") != user["email"]:
        abort(404)
    qr_url = make_qr_data_url(booking.get("qr_payload", booking_id))
    return render_template("ticket.html", booking=booking, qr_url=qr_url)


@app.route("/bookings")
def bookings_page():
    user = current_user()
    bookings_list: list[dict[str, Any]] = []
    error = None
    if user:
        try:
            for b in db_list_user_bookings(user["email"]):
                b["qr_url"] = make_qr_data_url(b.get("qr_payload", b["booking_id"]))
                bookings_list.append(b)
        except (ClientError, BotoCoreError) as exc:
            logger.error("Bookings query failed", extra={"extra_data": {"error": str(exc)[:200]}})
            error = "Unable to load bookings from DynamoDB. Check IAM permissions."
    return render_template("bookings.html", bookings=bookings_list, error=error)


@app.route("/sns/resubscribe", methods=["POST"])
def sns_resubscribe():
    if not verify_csrf():
        abort(400, "Invalid CSRF token.")
    user = current_user()
    if not user:
        return redirect(url_for("auth_page"))
    sns_info = subscribe_user_to_sns(user.get("contact_email") or user["email"])
    try:
        db_update_user_sns(user["email"], sns_info)
        session["sns_status"] = sns_info["status"]
        session["sns_message"] = sns_info["message"]
    except Exception:
        pass
    return redirect(url_for("bookings_page"))


# ---------------------------------------------------------------------------
# JSON Auth API (matches React SPA src/lib/api.ts)
# ---------------------------------------------------------------------------
@app.route("/api/auth/register", methods=["POST"])
def api_auth_register():
    body = request.get_json(silent=True) or {}
    name = str(body.get("name", "")).strip()
    email = str(body.get("email", "")).strip().lower()
    raw_phone = str(body.get("phone", "")).strip()
    phone = normalize_phone(raw_phone)
    password = str(body.get("password", ""))

    if len(name) < 2 or len(name) > 80:
        return jsonify({"error": "Please enter your full name (2–80 characters)."}), 400
    if not email and not raw_phone:
        return jsonify({"error": "Please enter a mobile number or an email address."}), 400
    if email and not EMAIL_RE.match(email):
        return jsonify({"error": "Please enter a valid email address."}), 400
    if raw_phone and not phone:
        return jsonify({"error": "Enter a valid 10-digit mobile number (or E.164 like +919876543210)."}), 400
    if len(password) < 6 or len(password) > 128:
        return jsonify({"error": "Password must be at least 6 characters."}), 400

    account_key = phone if (phone and not email) else email
    sns_info = (
        subscribe_user_to_sns(email)
        if email
        else {"status": "sent", "message": f"Mobile number {phone} registered for ticket SMS alerts."}
    )
    user_item = {
        "email": account_key,
        "contact_email": email,
        "phone": phone,
        "user_id": f"usr_{secrets.token_hex(6)}",
        "name": name,
        "password_hash": generate_password_hash(password, method="scrypt"),
        "created_at": datetime.now(timezone.utc).isoformat(),
        "sns_subscription_status": sns_info["status"],
        "sns_subscription_message": sns_info["message"],
        "sns_subscription_arn": sns_info.get("subscription_arn", ""),
    }
    try:
        if not db_create_user(user_item):
            return jsonify({"error": "An account with this mobile number or email already exists. Please sign in."}), 409
    except (ClientError, BotoCoreError) as exc:
        logger.error("API register failed", extra={"extra_data": {"error": str(exc)[:200]}})
        return jsonify({"error": "Could not create account in database."}), 500

    token = sign_auth_token(account_key, user_item["user_id"])
    return jsonify({"token": token, "user": sanitize_user_for_api(user_item)}), 201


@app.route("/api/auth/login", methods=["POST"])
def api_auth_login():
    body = request.get_json(silent=True) or {}
    identifier = str(body.get("identifier") or body.get("email") or "").strip()
    password = str(body.get("password", ""))
    if not identifier or not password:
        return jsonify({"error": "Please enter your mobile number/email and password."}), 400

    lookup_key = normalize_phone(identifier) if not EMAIL_RE.match(identifier.lower()) else identifier.lower()
    lookup_key = lookup_key or identifier.lower()
    try:
        user = db_get_user(lookup_key)
    except (ClientError, BotoCoreError) as exc:
        logger.error("API login failed", extra={"extra_data": {"error": str(exc)[:200]}})
        return jsonify({"error": "Could not reach database."}), 500

    if not user or not check_password_hash(user["password_hash"], password):
        return jsonify({"error": "Invalid mobile number/email or password."}), 401

    token = sign_auth_token(user["email"], user.get("user_id", ""))
    return jsonify({"token": token, "user": sanitize_user_for_api(user)})


@app.route("/api/auth/me")
def api_auth_me():
    user = current_user()
    if not user:
        return jsonify({"error": "Please sign in to continue."}), 401
    return jsonify({"user": sanitize_user_for_api(user)})


@app.route("/api/auth/sns-resubscribe", methods=["POST"])
def api_auth_sns_resubscribe():
    user = current_user()
    if not user:
        return jsonify({"error": "Please sign in to continue."}), 401
    target_email = user.get("contact_email") or (user["email"] if "@" in user.get("email", "") else "")
    if not target_email:
        return jsonify({"snsSubscription": {"status": "sent", "message": "No email linked to this account."}})
    sns_info = subscribe_user_to_sns(target_email)
    try:
        db_update_user_sns(user["email"], sns_info)
    except Exception:
        pass
    return jsonify({"snsSubscription": sns_info})


# ---------------------------------------------------------------------------
# JSON Movie, Showtime & Booking API Routes
# ---------------------------------------------------------------------------
@app.route("/api/genres")
def api_genres():
    if not TMDB_API_KEY:
        return jsonify({"tmdbConfigured": False, "usingFallback": True, "genres": FALLBACK_GENRES})
    gmap = get_genre_map()
    genres = [{"id": gid, "name": name} for gid, name in sorted(gmap.items(), key=lambda x: x[1])] or FALLBACK_GENRES
    return jsonify({"tmdbConfigured": True, "genres": genres})


@app.route("/api/movies")
def api_movies():
    lang = request.args.get("language", "te").lower()
    if lang not in VALID_LANGUAGES:
        lang = "te"
    status = "upcoming" if request.args.get("status") == "upcoming" else "now_playing"
    page = max(1, min(20, int(request.args.get("page", "1") or 1)))
    query = request.args.get("query", "").strip()[:80]
    genre_id = request.args.get("genreId", "").strip()
    if genre_id and not genre_id.isdigit():
        genre_id = ""

    if not TMDB_API_KEY:
        cached = [_normalize_movie_for_api(m) for m in db_read_cached_movies(lang, status)]
        if cached and not query and not genre_id:
            movies = cached if page == 1 else []
            msg = f"Showing cached movies from {'DynamoDB' if USE_DYNAMODB else 'local SQLite'}."
        else:
            movies = query_fallback_movies(lang, status, query, genre_id) if page == 1 else []
            msg = "Showing curated catalog with official YouTube trailers (TMDB_API_KEY not set)."
        return jsonify(
            {
                "tmdbConfigured": False,
                "usingFallback": True,
                "message": msg,
                "language": lang,
                "status": status,
                "movies": movies,
                "page": 1,
                "totalPages": 1 if movies else 0,
                "totalResults": len(movies),
            }
        )

    try:
        genre_map = get_genre_map()
        eff_query = query
        if eff_query:
            alias = {"telugu": "te", "hindi": "hi", "english": "en", "tamil": "ta"}
            if eff_query.lower() in alias:
                lang = alias[eff_query.lower()]
                eff_query = ""
        if eff_query:
            data = tmdb_get("/search/movie", {"query": eff_query, "page": page, "include_adult": "false", "language": "en-US"})
            movies = [map_tmdb_movie(r, lang, genre_map) for r in data.get("results", [])]
            movies.sort(key=lambda m: (1 if m["language"] == lang else 0, m["popularity"]), reverse=True)
        else:
            today = datetime.now(timezone.utc).date()
            params: dict[str, Any] = {
                "include_adult": "false",
                "include_video": "false",
                "language": "en-US",
                "page": page,
                "with_original_language": lang,
                "sort_by": "popularity.desc",
            }
            if genre_id:
                params["with_genres"] = genre_id
            if status == "now_playing":
                params["primary_release_date.gte"] = (today - timedelta(days=120)).isoformat()
                params["primary_release_date.lte"] = today.isoformat()
            else:
                params["primary_release_date.gte"] = (today + timedelta(days=1)).isoformat()
                params["primary_release_date.lte"] = (today + timedelta(days=240)).isoformat()
            data = tmdb_get("/discover/movie", params)
            movies = [map_tmdb_movie(r, lang, genre_map) for r in data.get("results", [])]
            if page == 1:
                db_cache_movies(movies, lang, status)

        return jsonify(
            {
                "tmdbConfigured": True,
                "language": lang,
                "status": status,
                "movies": movies,
                "page": int(data.get("page", page)),
                "totalPages": min(20, int(data.get("total_pages", 1))),
                "totalResults": int(data.get("total_results", len(movies))),
            }
        )
    except Exception as exc:
        logger.warning("TMDB fetch failed; falling back to cache/catalog", extra={"extra_data": {"error": str(exc)[:180]}})
        cached = [_normalize_movie_for_api(m) for m in db_read_cached_movies(lang, status)]
        movies = cached if (cached and page == 1 and not query) else (query_fallback_movies(lang, status, query, genre_id) if page == 1 else [])
        return jsonify(
            {
                "tmdbConfigured": True,
                "usingFallback": True,
                "language": lang,
                "status": status,
                "movies": movies,
                "page": 1,
                "totalPages": 1 if movies else 0,
                "totalResults": len(movies),
                "message": "TMDB unreachable; showing cached/curated movies.",
            }
        )


@app.route("/api/movies/<int:movie_id>")
def api_movie_detail(movie_id: int):
    fallback_hit = next((m for m in CURATED_FALLBACK_MOVIES if m["id"] == movie_id), None)
    if fallback_hit:
        base = _fallback_movie_item(fallback_hit)
        return jsonify(
            {
                **base,
                "runtime": fallback_hit["runtime"],
                "tagline": fallback_hit["tagline"],
                "director": fallback_hit["director"],
                "cast": [{**c, "profile_url": None, "profileUrl": None} for c in fallback_hit["cast"]],
                "trailer": {"key": fallback_hit["trailer_key"], "name": fallback_hit["trailer_name"], "site": "YouTube", "official": True},
            }
        )
    if not TMDB_API_KEY:
        return jsonify({"error": "TMDB_API_KEY is not configured."}), 503
    try:
        raw = tmdb_get(f"/movie/{movie_id}", {"language": "en-US", "append_to_response": "credits,videos"})
        movie = map_tmdb_movie(raw, str(raw.get("original_language") or "en"), get_genre_map())
        director = next((c.get("name") for c in (raw.get("credits", {}).get("crew") or []) if c.get("job") == "Director"), None)
        cast = [
            {
                "id": c.get("id"),
                "name": c.get("name", ""),
                "character": c.get("character", ""),
                "profile_url": safe_tmdb_img(TMDB_PROFILE_W185, c.get("profile_path")),
                "profileUrl": safe_tmdb_img(TMDB_PROFILE_W185, c.get("profile_path")),
            }
            for c in (raw.get("credits", {}).get("cast") or [])[:10]
        ]
        yt = [
            v for v in (raw.get("videos", {}).get("results") or [])
            if v.get("site") == "YouTube" and v.get("key") and SAFE_YT_KEY_RE.match(v["key"])
        ]
        picked = (
            next((v for v in yt if v.get("official") and v.get("type") == "Trailer"), None)
            or next((v for v in yt if v.get("type") == "Trailer"), None)
            or next((v for v in yt if v.get("type") == "Teaser"), None)
            or (yt[0] if yt else None)
        )
        return jsonify(
            {
                **movie,
                "runtime": raw.get("runtime"),
                "tagline": raw.get("tagline", ""),
                "director": director,
                "cast": cast,
                "trailer": {"key": picked["key"], "name": picked.get("name", "Trailer"), "site": "YouTube", "official": bool(picked.get("official"))} if picked else None,
            }
        )
    except Exception as exc:
        return jsonify({"error": str(exc)[:180]}), 502


@app.route("/api/showtimes")
def api_showtimes():
    city_param = request.args.get("city", CITIES[0]).strip()
    selected_city = city_param if city_param in CITIES else CITIES[0]
    return jsonify(
        {
            "cities": CITIES,
            "selectedCity": selected_city,
            "dates": get_upcoming_dates(),
            "theatres": get_theatres_for_city(selected_city),
            "pricing": PRICING,
        }
    )


@app.route("/api/bookings/availability")
def api_seat_availability():
    movie_id = request.args.get("movieId", "").strip()
    theatre_id = request.args.get("theatreId", "").strip()
    screen_id = request.args.get("screenId", "").strip()
    show_date = request.args.get("date", "").strip()
    show_time = request.args.get("time", "").strip()
    if not (movie_id.isdigit() and theatre_id and show_date and show_time):
        return jsonify({"bookedSeats": []})
    try:
        booked = db_get_booked_seats(movie_id, theatre_id, show_date, show_time, screen_id)
    except (ClientError, BotoCoreError) as exc:
        logger.warning("Availability lookup warning", extra={"extra_data": {"error": str(exc)[:160]}})
        booked = []
    return jsonify({"bookedSeats": booked})


@app.route("/api/bookings", methods=["POST"])
def api_create_booking():
    # Require CSRF for cookie sessions; Bearer token API calls are CSRF-safe by design
    if not _get_bearer_token() and not verify_csrf():
        return jsonify({"error": "Security token expired. Refresh and try again."}), 400
    user = current_user()
    if not user:
        return jsonify({"error": "Please sign in to lock your seats and book tickets."}), 401

    body = request.get_json(silent=True) or {}
    movie_id = str(body.get("movieId", "")).strip()
    movie_title = str(body.get("movieTitle", "")).strip()[:140]
    lang = str(body.get("language", "en")).lower()
    if lang not in VALID_LANGUAGES:
        lang = "en"
    city = str(body.get("city", "")).strip()
    theatre_id = str(body.get("theatreId", "")).strip()
    screen_id = str(body.get("screenId", "")).strip()
    show_date = str(body.get("date", "")).strip()
    show_time = str(body.get("time", "")).strip()
    payment_method = str(body.get("paymentMethod", "Demo UPI")).strip()[:40]
    poster_url = str(body.get("posterUrl") or "").strip()
    backdrop_url = str(body.get("backdropUrl") or "").strip()
    raw_seats = body.get("seats") if isinstance(body.get("seats"), list) else []

    if not movie_id.isdigit() or not movie_title:
        return jsonify({"error": "Invalid movie selection."}), 400
    if city not in CITIES:
        return jsonify({"error": "Please select a valid city."}), 400
    theatre = next((t for t in get_theatres_for_city(city) if t["id"] == theatre_id), None)
    if not theatre:
        return jsonify({"error": "Invalid theatre selection."}), 400
    valid_dates = {d["value"] for d in get_upcoming_dates()}
    if show_date not in valid_dates or show_time not in theatre["times"]:
        return jsonify({"error": "Invalid date or showtime."}), 400

    unique_seats = list(dict.fromkeys(str(s).strip().upper() for s in raw_seats if str(s).strip()))
    if not unique_seats:
        return jsonify({"error": "Please select at least one seat."}), 400
    if len(unique_seats) > 10:
        return jsonify({"error": "Maximum 10 seats allowed per booking."}), 400

    priced_seats = []
    for sid in unique_seats:
        info = get_seat_tier_and_price(sid)
        if not info:
            return jsonify({"error": f"Invalid seat code: {sid}"}), 400
        priced_seats.append({"id": sid, "tier": info[0], "price": info[1]})

    subtotal = sum(s["price"] for s in priced_seats)
    convenience_fee = len(priced_seats) * PRICING["convenience_fee_per_seat"]
    gst = round((subtotal + convenience_fee) * PRICING["gst_rate"], 2)
    total = round(subtotal + convenience_fee + gst, 2)

    booking_id = f"MM-{secrets.token_hex(4).upper()}"
    payment_ref = f"PAY-{secrets.token_hex(5).upper()}"
    created_at = datetime.now(timezone.utc).isoformat()
    qr_payload = json.dumps(
        {
            "id": booking_id,
            "movie": movie_title,
            "theatre": theatre["name"],
            "screen": theatre["screen_label"],
            "date": show_date,
            "time": show_time,
            "seats": unique_seats,
            "total": total,
        }
    )

    booking_record = {
        "booking_id": booking_id,
        "user_email": user["email"],
        "contact_email": user.get("contact_email", user["email"] if "@" in user["email"] else ""),
        "user_phone": user.get("phone", ""),
        "user_name": user["name"],
        "movie_id": movie_id,
        "movie_title": movie_title,
        "language": lang,
        "language_label": LANGUAGE_LABELS[lang],
        "poster_url": poster_url,
        "backdrop_url": backdrop_url,
        "city": city,
        "theatre_id": theatre["id"],
        "theatre_name": theatre["name"],
        "screen_id": screen_id or theatre["screen_id"],
        "screen_label": theatre["screen_label"],
        "show_date": show_date,
        "show_time": show_time,
        "seats": priced_seats,
        "subtotal": subtotal,
        "convenience_fee": convenience_fee,
        "gst": gst,
        "total": total,
        "payment_method": payment_method,
        "payment_ref": payment_ref,
        "created_at": created_at,
        "qr_payload": qr_payload,
        "email_status": "pending",
        "email_message": "Dispatching notification...",
    }

    pfx = _lock_prefix(movie_id, theatre_id, show_date, show_time, screen_id)
    lock_keys = [f"{pfx}{s['id']}" for s in priced_seats]

    try:
        ok, conflicts = db_create_booking_atomic(booking_record, lock_keys)
    except (ClientError, BotoCoreError) as exc:
        logger.error("Booking transaction failed", extra={"extra_data": {"error": str(exc)[:200]}})
        return jsonify({"error": "Could not complete booking due to a database error."}), 500

    if not ok:
        logger.info("Double booking blocked", extra={"extra_data": {"seats": conflicts, "movie_id": movie_id}})
        return (
            jsonify(
                {
                    "error": f"Seat(s) {', '.join(conflicts)} already booked. Please pick different seats.",
                    "conflicts": conflicts,
                }
            ),
            409,
        )

    email_res = publish_booking_to_sns(booking_record)
    booking_record["email_status"] = email_res["status"]
    booking_record["email_message"] = email_res["message"]
    booking_record["sns_message_id"] = email_res.get("message_id", "")
    try:
        db_update_booking_notification(booking_id, email_res)
    except Exception:
        pass

    return (
        jsonify(
            {
                "bookingId": booking_id,
                "redirectUrl": url_for("ticket_page", booking_id=booking_id),
                "email": email_res,
                "booking": serialize_booking_for_api(booking_record),
            }
        ),
        201,
    )


@app.route("/api/bookings/my")
def api_bookings_my():
    user = current_user()
    if not user:
        return jsonify({"error": "Please sign in to view your bookings."}), 401
    try:
        items = db_list_user_bookings(user["email"])
    except (ClientError, BotoCoreError) as exc:
        logger.error("Bookings history failed", extra={"extra_data": {"error": str(exc)[:200]}})
        return jsonify({"error": "Unable to load bookings from database."}), 500
    return jsonify({"bookings": [serialize_booking_for_api(b) for b in items]})


@app.route("/api/bookings/<booking_id>/resend-notification", methods=["POST"])
def api_resend_notification(booking_id: str):
    if not _get_bearer_token() and not verify_csrf():
        return jsonify({"error": "Security token expired. Refresh and try again."}), 400
    user = current_user()
    if not user:
        return jsonify({"error": "Please sign in."}), 401
    booking = db_get_booking(booking_id)
    if not booking or booking.get("user_email") != user["email"]:
        return jsonify({"error": "Booking not found."}), 404
    email_res = publish_booking_to_sns(booking)
    booking["email_status"] = email_res["status"]
    booking["email_message"] = email_res["message"]
    booking["sns_message_id"] = email_res.get("message_id", "")
    try:
        db_update_booking_notification(booking_id, email_res)
    except Exception:
        pass
    return jsonify({"booking": serialize_booking_for_api(booking)})


@app.route("/api/bookings/<booking_id>", methods=["DELETE"])
def api_delete_booking(booking_id: str):
    if not _get_bearer_token() and not verify_csrf():
        return jsonify({"error": "Security token expired. Refresh and try again."}), 400
    user = current_user()
    if not user:
        return jsonify({"error": "Please sign in."}), 401
    try:
        released = db_delete_booking(booking_id, user["email"])
    except (ClientError, BotoCoreError) as exc:
        logger.error("Booking cancel failed", extra={"extra_data": {"error": str(exc)[:200]}})
        return jsonify({"error": "Could not cancel booking."}), 500
    if released is None:
        return jsonify({"error": "Booking not found."}), 404
    return jsonify({"cancelled": True, "bookingId": booking_id, "releasedSeats": released})


@app.errorhandler(404)
def handle_404(err):
    if request.path.startswith("/api/"):
        return jsonify({"error": "API endpoint not found."}), 404
    return err


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", "5000")), debug=False)

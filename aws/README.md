# Movie Magic — Midnight Premiere (AWS Python Flask Edition)

Backend package using **Python Flask + Boto3 + Amazon DynamoDB + Amazon SNS** with **EC2 IAM Role (`MovieMagicEC2Role`)** authentication and an offline **SQLite Local Demo Mode (`STORAGE_MODE=local`)**.

## Existing AWS Resources Used (`ap-south-1` — Mumbai)
No duplicate tables or topics are created.

| Resource | Exact Name / Schema |
| --- | --- |
| DynamoDB Users | `MovieMagic_Users` — PK: `email` (String) |
| DynamoDB Movies | `MovieMagic_Movies` — PK: `movie_id` (String), GSI `LanguageStatusIndex` (`lang_status`, `popularity_key`) |
| DynamoDB Bookings | `MovieMagic_Bookings` — PK: `booking_id` (String), GSI `UserBookingsIndex` (`user_email`, `created_at`) — also holds conditional `LOCK#...` items |
| SNS Topic | Verify exact spelling (`movie-Magic-Tickete`) and copy full ARN into `SNS_TOPIC_ARN` |
| EC2 IAM Role | `MovieMagicEC2Role` (`Movie Magic DynamoDB Access` + `Movie Magic SNS Publish`) |

> **IAM Policy Reminder**: Replace `YOUR_ACCOUNT_ID` and `YOUR_VERIFIED_TOPIC_NAME` in `/aws/iam_policy.json` after verifying them in AWS Console. Do not hardcode AWS access keys anywhere.

---

## Local Demo Mode (No AWS Credentials Required)

```bash
cd aws
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
# Leave STORAGE_MODE=local
python3 app.py
```

- Open `http://localhost:5000` (Jinja2 UI) or check `http://localhost:5000/api/health`.
- Data persists in `aws/data/movie_magic_local.db` (SQLite with `BEGIN IMMEDIATE` atomic seat locks).
- 20 curated Telugu/Hindi/English/Tamil movies with official YouTube trailers load automatically even without `TMDB_API_KEY`.
- Ticket notifications are simulated and logged cleanly to stdout as JSON.

---

## Optional: Point the React Frontend at Flask

The React app in `/` keeps working unchanged against `/api/...` by default. To point it at a running Flask server, set:

```env
VITE_API_BASE_URL=https://your-ec2-domain-or-ip
```

And add your frontend origin to `ALLOWED_ORIGINS` inside `aws/.env`.

---

## Ubuntu 24.04 EC2 Deployment (Using Existing `MovieMagicEC2Role`)

1. **Verify IAM Policy (`Movie Magic DynamoDB Access`)**:
   - Confirm the 5 ARNs in `ap-south-1` use your real 12-digit AWS Account ID.
   - Ensure `dynamodb:BatchWriteItem` (for movie caching) and `dynamodb:DeleteItem` (for booking cancellation) are allowed alongside `GetItem`, `PutItem`, `UpdateItem`, `Query`, `Scan`, `BatchGetItem`, `ConditionCheckItem`, and `DescribeTable`.
   - Confirm `Movie Magic SNS Publish` allows `sns:Publish` and `sns:Subscribe` on your verified topic ARN (plus `Resource: "*"` only if using direct SMS).
2. **Launch EC2**:
   - Ubuntu 24.04 LTS (`t3.micro` or `t3.small`).
   - Security Group: Port `22` (My IP only), Port `80` (`0.0.0.0/0`), Port `443` (`0.0.0.0/0`). Do **not** expose port `5000`.
   - Under **Advanced details → IAM instance profile**, attach **`MovieMagicEC2Role`**.
3. **Install & Configure**:
   ```bash
   sudo apt update && sudo apt install -y python3-venv python3-pip nginx git
   sudo mkdir -p /opt/movie-magic && sudo chown -R $USER:$USER /opt/movie-magic
   # Clone or copy repo into /opt/movie-magic
   cd /opt/movie-magic/aws
   python3 -m venv /opt/movie-magic/venv
   source /opt/movie-magic/venv/bin/activate
   pip install --upgrade pip && pip install -r requirements.txt
   cp .env.example .env && chmod 600 .env
   nano .env
   ```
   Set these values in `/opt/movie-magic/aws/.env` (zero AWS keys):
   ```env
   STORAGE_MODE=dynamodb
   AWS_REGION=ap-south-1
   USERS_TABLE=MovieMagic_Users
   MOVIES_TABLE=MovieMagic_Movies
   BOOKINGS_TABLE=MovieMagic_Bookings
   SNS_TOPIC_ARN=arn:aws:sns:ap-south-1:<YOUR_ACCOUNT_ID>:<EXACT_TOPIC_NAME>
   ALLOWED_ORIGINS=https://your-frontend-origin
   FLASK_SECRET_KEY=<python3 -c "import secrets; print(secrets.token_hex(32))">
   COOKIE_SECURE=false
   ENABLE_CLOUDWATCH_LOGS=true
   ```
   *(Skip `dynamodb_schema.py` — your 3 tables already exist!)*
4. **Start Gunicorn & Nginx**:
   ```bash
   sudo cp /opt/movie-magic/aws/movie-magic.service /etc/systemd/system/movie-magic.service
   sudo systemctl daemon-reload
   sudo systemctl enable --now movie-magic
   sudo systemctl status movie-magic

   sudo cp /opt/movie-magic/aws/nginx.conf /etc/nginx/sites-available/movie-magic
   sudo sed -i "s/YOUR_DOMAIN_OR_EC2_PUBLIC_IP/$(curl -s http://checkip.amazonaws.com)/" /etc/nginx/sites-available/movie-magic
   sudo ln -sf /etc/nginx/sites-available/movie-magic /etc/nginx/sites-enabled/movie-magic
   sudo rm -f /etc/nginx/sites-enabled/default
   sudo nginx -t && sudo systemctl reload nginx
   ```

---

## Real AWS Testing Checklist (After EC2 Deployment)
- [ ] `curl http://<EC2_IP>/api/health` returns `"storageMode": "dynamodb"` and `"snsConfigured": true`.
- [ ] Register a test email account and verify item appears in `MovieMagic_Users` (PK: `email`).
- [ ] Click the AWS SNS confirmation link sent to the inbox.
- [ ] Sign in and browse Telugu/Hindi/English/Tamil movies; confirm `MovieMagic_Movies` caches items using `LanguageStatusIndex`.
- [ ] Book seats and confirm both `MM-...` booking and `LOCK#...` rows appear in `MovieMagic_Bookings`.
- [ ] Open a second browser tab and verify double-booking the same seat returns HTTP `409`.
- [ ] Check `/bookings` (`UserBookingsIndex`) and confirm SNS ticket email arrives.
- [ ] Cancel a test booking via `DELETE /api/bookings/<id>` and verify seats unlock immediately.
- [ ] Check CloudWatch Logs (`/movie-magic/app`) or `sudo journalctl -u movie-magic -n 50` for clean JSON logs.

"""
Idempotent DynamoDB table creator for Movie Magic (AWS Edition).
Uses the EC2 IAM Role (or standard AWS CLI credential chain) — NO hardcoded keys.

Creates exactly 3 tables:
  1. MovieMagic_Users    (PK: email)
  2. MovieMagic_Movies   (PK: movie_id, GSI: LanguageStatusIndex)
  3. MovieMagic_Bookings (PK: booking_id, GSI: UserBookingsIndex)
     Note: Atomic seat lock items ("LOCK#<show_key>#<seat_id>") live in Bookings
     and are written via TransactWriteItems with attribute_not_exists(booking_id)
     to strictly prevent double booking without needing a 4th table.
"""

import os
import boto3
from botocore.exceptions import ClientError
from dotenv import load_dotenv

load_dotenv()

REGION = os.environ.get("AWS_REGION", "ap-south-1")
USERS_TABLE = os.environ.get("DDB_USERS_TABLE", "MovieMagic_Users")
MOVIES_TABLE = os.environ.get("DDB_MOVIES_TABLE", "MovieMagic_Movies")
BOOKINGS_TABLE = os.environ.get("DDB_BOOKINGS_TABLE", "MovieMagic_Bookings")


def create_table_if_missing(ddb_client, params: dict) -> None:
    name = params["TableName"]
    try:
        ddb_client.describe_table(TableName=name)
        print(f"[OK] Table already exists: {name}")
        return
    except ClientError as exc:
        if exc.response["Error"]["Code"] != "ResourceNotFoundException":
            raise

    print(f"[CREATE] Creating table: {name} ...")
    ddb_client.create_table(**params)
    waiter = ddb_client.get_waiter("table_exists")
    waiter.wait(TableName=name, WaiterConfig={"Delay": 3, "MaxAttempts": 30})
    print(f"[READY] Table active: {name}")


def main() -> None:
    ddb = boto3.client("dynamodb", region_name=REGION)

    # 1. Users table
    create_table_if_missing(
        ddb,
        {
            "TableName": USERS_TABLE,
            "BillingMode": "PAY_PER_REQUEST",
            "AttributeDefinitions": [
                {"AttributeName": "email", "AttributeType": "S"},
            ],
            "KeySchema": [
                {"AttributeName": "email", "KeyType": "HASH"},
            ],
            "SSESpecification": {"Enabled": True},
        },
    )

    # 2. Movies table with GSI for language + status browsing
    create_table_if_missing(
        ddb,
        {
            "TableName": MOVIES_TABLE,
            "BillingMode": "PAY_PER_REQUEST",
            "AttributeDefinitions": [
                {"AttributeName": "movie_id", "AttributeType": "S"},
                {"AttributeName": "lang_status", "AttributeType": "S"},
                {"AttributeName": "popularity_key", "AttributeType": "S"},
            ],
            "KeySchema": [
                {"AttributeName": "movie_id", "KeyType": "HASH"},
            ],
            "GlobalSecondaryIndexes": [
                {
                    "IndexName": "LanguageStatusIndex",
                    "KeySchema": [
                        {"AttributeName": "lang_status", "KeyType": "HASH"},
                        {"AttributeName": "popularity_key", "KeyType": "RANGE"},
                    ],
                    "Projection": {"ProjectionType": "ALL"},
                }
            ],
            "SSESpecification": {"Enabled": True},
        },
    )

    # 3. Bookings table with GSI for per-user booking history
    #    Atomic seat locks use booking_id = "LOCK#<movie>#<theatre>#<date>#<time>#<seat>"
    create_table_if_missing(
        ddb,
        {
            "TableName": BOOKINGS_TABLE,
            "BillingMode": "PAY_PER_REQUEST",
            "AttributeDefinitions": [
                {"AttributeName": "booking_id", "AttributeType": "S"},
                {"AttributeName": "user_email", "AttributeType": "S"},
                {"AttributeName": "created_at", "AttributeType": "S"},
            ],
            "KeySchema": [
                {"AttributeName": "booking_id", "KeyType": "HASH"},
            ],
            "GlobalSecondaryIndexes": [
                {
                    "IndexName": "UserBookingsIndex",
                    "KeySchema": [
                        {"AttributeName": "user_email", "KeyType": "HASH"},
                        {"AttributeName": "created_at", "KeyType": "RANGE"},
                    ],
                    "Projection": {"ProjectionType": "ALL"},
                }
            ],
            "SSESpecification": {"Enabled": True},
        },
    )

    print("\nAll 3 Movie Magic DynamoDB tables are ready in region:", REGION)


if __name__ == "__main__":
    main()

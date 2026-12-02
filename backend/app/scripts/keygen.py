"""Print a new GOOGLE_TOKEN_KEY (32 random bytes, urlsafe base64) for .env.

    docker compose run --rm --no-deps backend backseatfin-keygen
or without the image:
    python3 -c "import base64, os; print(base64.urlsafe_b64encode(os.urandom(32)).decode())"
"""

from app.tube.google_crypto import new_key

if __name__ == "__main__":
    print(new_key())

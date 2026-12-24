"""Print a new TOKEN_KEY (32 random bytes, urlsafe base64) for .env.

    docker compose run --rm --no-deps backend backseatfin-keygen
or without the image:
    python3 -c "import base64, os; print(base64.urlsafe_b64encode(os.urandom(32)).decode())"
"""

from app.core.secrets import new_key

if __name__ == "__main__":
    print(new_key())

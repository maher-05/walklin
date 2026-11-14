import sys
from pathlib import Path

# Find the multimedia folder
MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent

# Add the database folder to Python's search path
sys.path.insert(0, str(MULTIMEDIA_DIR / "database"))

# Import the connection function
from connection import get_connection

try:
    connection = get_connection()

    print("Connected to PostgreSQL successfully!")

    cursor = connection.cursor()

    cursor.execute("SELECT version();")

    result = cursor.fetchone()

    print(result[0])

    cursor.close()
    connection.close()

except Exception as e:
    print("Connection failed:", e)
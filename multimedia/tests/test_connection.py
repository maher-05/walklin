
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

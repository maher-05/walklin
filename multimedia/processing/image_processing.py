
import cv2


def resize_image(image, max_width=640):

    # Get the original image dimensions
    height, width = image.shape[:2]

    # If the image is already small enough
    if width <= max_width:
        return image

    # Calculate the new height
    ratio = max_width / width
    new_height = int(height * ratio)

    # Resize the image
    resized = cv2.resize(image, (max_width, new_height))

    return resized

def calculate_blur(image):

    # Convert the image to grayscale
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)

    # Calculate the Laplacian variance
    blur_score = cv2.Laplacian(gray, cv2.CV_64F).var()

    return blur_score

def is_good_frame(image, threshold=100):

    # Calculate the blur score
    blur_score = calculate_blur(image)

    # Check if the image is sharp enough
    if blur_score >= threshold:
        return True

    return False

def process_frame(image):

    # Resize the image
    resized = resize_image(image)

    # Calculate blur score
    blur_score = calculate_blur(resized)

    # Check image quality
    good_frame = is_good_frame(resized)

    # Return all results
    return resized, blur_score, good_frame

def process_and_save_frame(image, filename):

    # Process the image
    processed_image, blur_score, good_frame = process_frame(image)

    # Save only if the frame is good
    if good_frame:
        from storage.image_storage import save_image

        image_path = save_image(processed_image, filename)

        return image_path, blur_score, True

    return None, blur_score, False

def evaluate_frame(image_bgr):

    processed_image, blur_score, accepted = process_frame(image_bgr)

    return processed_image, blur_score, accepted
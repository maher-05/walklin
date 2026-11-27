
import open_clip
import torch
from PIL import Image

# Load the OpenCLIP model once
model, _, preprocess = open_clip.create_model_and_transforms(
    "ViT-B-32",
    pretrained="laion2b_s34b_b79k"
)

model.eval()


def generate_image_embedding(image_path):

    # Open the image and convert it to RGB
    image = Image.open(image_path).convert("RGB")

    # Prepare the image for OpenCLIP
    image_tensor = preprocess(image).unsqueeze(0)

    # Generate the embedding
    with torch.no_grad():
        embedding = model.encode_image(image_tensor)

        # Normalize the embedding
        embedding = embedding / embedding.norm(dim=-1, keepdim=True)

    # Convert the result to a Python list
    return embedding[0].tolist()


def generate_text_embedding(text):

    if not isinstance(text, str) or not text.strip():
        raise ValueError("Text cannot be empty.")

    # Convert text into OpenCLIP tokens
    tokenizer = open_clip.get_tokenizer("ViT-B-32")
    text_tokens = tokenizer([text])

    # Generate text embedding
    with torch.no_grad():
        embedding = model.encode_text(text_tokens)

        # Normalize the embedding
        embedding = embedding / embedding.norm(
            dim=-1, keepdim=True
        )

    return embedding[0].tolist()

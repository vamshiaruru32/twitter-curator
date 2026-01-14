"""
Twitter Content Filter - Classification Server (v2)

A local FastAPI server that uses Claude Agent SDK to classify tweets.
Supports both text and images.
"""

import asyncio
import base64
import json
import re
import traceback
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

import httpx
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from claude_agent_sdk import (
    query,
    ClaudeAgentOptions,
    AssistantMessage,
    TextBlock,
    ResultMessage,
)

app = FastAPI(title="Twitter Content Filter API")

# Allow requests from browser extension
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class Tweet(BaseModel):
    id: str
    text: str
    images: list[str] = []  # List of image URLs


class ClassifyRequest(BaseModel):
    tweets: list[Tweet]


class ClassificationResult(BaseModel):
    id: str
    decision: Literal["KEEP", "HIDE"]
    reason: str
    confidence: float


class ClassifyResponse(BaseModel):
    results: list[ClassificationResult]


class FeedbackRequest(BaseModel):
    tweet_id: str
    tweet_text: str
    tweet_images: list[str] = []
    original_decision: Literal["KEEP", "HIDE"]
    original_reason: str
    original_confidence: float
    corrected_decision: Literal["KEEP", "HIDE"]
    user_reason: str | None = None
    timestamp: str


class FeedbackResponse(BaseModel):
    success: bool
    message: str
    feedback_id: str


# Feedback storage
FEEDBACK_FILE = Path(__file__).parent / "feedback.json"


def save_feedback(entry: dict) -> None:
    """Append feedback to JSON file."""
    data = {"version": 1, "feedbacks": []}
    if FEEDBACK_FILE.exists():
        try:
            data = json.loads(FEEDBACK_FILE.read_text())
        except json.JSONDecodeError:
            pass
    data["feedbacks"].append(entry)
    FEEDBACK_FILE.write_text(json.dumps(data, indent=2))


CLASSIFICATION_PROMPT = """You are a tweet classifier. Classify each tweet below as KEEP or HIDE.

HIDE if the tweet contains:
- Political drama, arguments, or conflict
- Rage bait designed to provoke anger
- Dunking on or mocking others
- Distressing or negative news
- Outrage farming
- Drama or beef between people
- Mean-spirited or cruel content
- Victim mentality or complaining
- Controversial or divisive content
- Romance posts that are exclusively about romance in non-fandom contexts (but allow romance discussions in fictional works, books, or fandom)
- Manosphere content (men's rights, pickup artistry, anti-feminism, toxic masculinity)

KEEP if the tweet contains:
- Informative or educational content
- Creative work (art, writing, etc.)
- Positive or wholesome content
- Neutral updates or announcements
- Non-mean humor
- AI tips, tutorials, or tech news
- Constructive discussion
- Fan art or creative content

If images are provided, analyze them along with the text.

Respond with ONLY a JSON array. No other text before or after.

{tweets}

JSON Response format:
[{{"id": "tweet_id_here", "decision": "KEEP", "reason": "short reason", "confidence": 0.9}}]"""


async def fetch_image_as_base64(url: str) -> tuple[str, str] | None:
    """Fetch an image from URL and return (base64_data, media_type)."""
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.get(url)
            response.raise_for_status()

            content_type = response.headers.get("content-type", "image/jpeg")
            media_type = content_type.split(";")[0].strip()

            # Validate it's an image
            if not media_type.startswith("image/"):
                print(f"[WARN] URL {url[:50]} is not an image: {media_type}")
                return None

            base64_data = base64.b64encode(response.content).decode("utf-8")
            return (base64_data, media_type)

    except Exception as e:
        print(f"[WARN] Failed to fetch image {url[:50]}: {e}")
        return None


async def build_prompt_with_images(tweets: list[Tweet]) -> str:
    """Build prompt text with images described."""

    prompt_parts = []

    for i, tweet in enumerate(tweets):
        tweet_desc = f"{i + 1}. [ID: {tweet.id}]"

        if tweet.text:
            tweet_desc += f' Text: "{tweet.text[:500]}"'

        if tweet.images:
            tweet_desc += f" (has {len(tweet.images)} image(s))"

        prompt_parts.append(tweet_desc)

    tweets_text = "\nTweets:\n" + "\n".join(prompt_parts)
    return CLASSIFICATION_PROMPT.format(tweets=tweets_text)


async def create_streaming_input(tweets: list[Tweet]):
    """Create streaming input with text and images for Claude."""

    # First, yield the text prompt
    prompt = await build_prompt_with_images(tweets)
    yield {"type": "text", "text": prompt}

    # Then yield images for each tweet
    for tweet in tweets:
        for img_url in tweet.images[:2]:  # Limit to 2 images per tweet
            img_data = await fetch_image_as_base64(img_url)
            if img_data:
                base64_data, media_type = img_data
                yield {
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "media_type": media_type,
                        "data": base64_data,
                    },
                }
                print(f"[DEBUG] Added image for tweet {tweet.id}")


async def classify_with_claude(tweets: list[Tweet]) -> list[ClassificationResult]:
    """Use Claude Agent SDK to classify tweets with text and images."""

    has_images = any(tweet.images for tweet in tweets)
    print(f"[DEBUG] Classifying {len(tweets)} tweets (has_images={has_images})...")

    full_response = ""

    try:
        if has_images:
            # Use streaming input for images
            async def input_stream():
                async for item in create_streaming_input(tweets):
                    yield item

            async for message in query(
                prompt=input_stream(),
                options=ClaudeAgentOptions(
                    allowed_tools=[],
                    disallowed_tools=["Bash", "Read", "Write", "Edit", "Glob", "Grep"],
                ),
            ):
                if isinstance(message, AssistantMessage):
                    for block in message.content:
                        if isinstance(block, TextBlock):
                            full_response += block.text
                elif isinstance(message, ResultMessage):
                    if message.result:
                        full_response = message.result
                elif hasattr(message, "result") and message.result:
                    full_response = message.result
        else:
            # Text-only mode (simpler, proven to work)
            prompt = await build_prompt_with_images(tweets)

            async for message in query(
                prompt=prompt,
                options=ClaudeAgentOptions(
                    allowed_tools=[],
                    disallowed_tools=["Bash", "Read", "Write", "Edit", "Glob", "Grep"],
                ),
            ):
                if isinstance(message, AssistantMessage):
                    for block in message.content:
                        if isinstance(block, TextBlock):
                            full_response += block.text
                elif isinstance(message, ResultMessage):
                    if message.result:
                        full_response = message.result
                elif hasattr(message, "result") and message.result:
                    full_response = message.result

    except Exception as e:
        print(f"[ERROR] Claude SDK error: {e}")
        traceback.print_exc()

        # If image mode failed, retry without images
        if has_images:
            print("[INFO] Retrying without images...")
            return await classify_text_only(tweets)
        raise

    print(f"[DEBUG] Full response: {full_response[:500]}...")

    return parse_classification_response(full_response, tweets)


async def classify_text_only(tweets: list[Tweet]) -> list[ClassificationResult]:
    """Fallback: classify using only text."""

    prompt = await build_prompt_with_images(tweets)
    full_response = ""

    async for message in query(
        prompt=prompt,
        options=ClaudeAgentOptions(
            allowed_tools=[],
            disallowed_tools=["Bash", "Read", "Write", "Edit", "Glob", "Grep"],
        ),
    ):
        if isinstance(message, AssistantMessage):
            for block in message.content:
                if isinstance(block, TextBlock):
                    full_response += block.text
        elif isinstance(message, ResultMessage):
            if message.result:
                full_response = message.result
        elif hasattr(message, "result") and message.result:
            full_response = message.result

    return parse_classification_response(full_response, tweets)


def parse_classification_response(
    full_response: str, tweets: list[Tweet]
) -> list[ClassificationResult]:
    """Parse the JSON response from Claude."""

    try:
        # Try to extract JSON array from response
        json_match = re.search(r"\[[\s\S]*?\]", full_response)
        if json_match:
            results_data = json.loads(json_match.group())
        else:
            results_data = json.loads(full_response)

        results = []
        for item in results_data:
            decision = item.get("decision", "KEEP").upper()
            if decision not in ("KEEP", "HIDE"):
                decision = "KEEP"

            results.append(
                ClassificationResult(
                    id=str(item.get("id", "")),
                    decision=decision,
                    reason=item.get("reason", "unknown"),
                    confidence=float(item.get("confidence", 0.5)),
                )
            )

        print(f"[DEBUG] Parsed {len(results)} results")
        return results

    except (json.JSONDecodeError, KeyError, TypeError) as e:
        print(f"[ERROR] Failed to parse Claude response: {e}")
        print(f"[ERROR] Response was: {full_response}")
        return [
            ClassificationResult(
                id=t.id, decision="KEEP", reason="parse error", confidence=0.5
            )
            for t in tweets
        ]


@app.get("/health")
async def health_check():
    """Health check endpoint."""
    return {"status": "ok"}


@app.post("/classify", response_model=ClassifyResponse)
async def classify_tweets(request: ClassifyRequest):
    """Classify a batch of tweets using Claude."""

    print(f"[API] Received request with {len(request.tweets)} tweets")

    if not request.tweets:
        return ClassifyResponse(results=[])

    if len(request.tweets) > 20:
        raise HTTPException(status_code=400, detail="Maximum 20 tweets per request")

    try:
        results = await classify_with_claude(request.tweets)
        print(f"[API] Returning {len(results)} classification results")
        return ClassifyResponse(results=results)
    except Exception as e:
        print(f"[API ERROR] Classification failed: {e}")
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Classification failed: {str(e)}")


@app.post("/feedback", response_model=FeedbackResponse)
async def submit_feedback(request: FeedbackRequest):
    """Receive and store user feedback on tweet classifications."""
    print(f"[API] Received feedback for tweet {request.tweet_id}")

    feedback_id = str(uuid.uuid4())

    entry = {
        "id": feedback_id,
        "tweet_id": request.tweet_id,
        "tweet_text": request.tweet_text,
        "tweet_images": request.tweet_images,
        "original_decision": request.original_decision,
        "original_reason": request.original_reason,
        "original_confidence": request.original_confidence,
        "corrected_decision": request.corrected_decision,
        "user_reason": request.user_reason,
        "client_timestamp": request.timestamp,
        "server_timestamp": datetime.now(timezone.utc).isoformat(),
    }

    try:
        save_feedback(entry)
        print(f"[API] Feedback {feedback_id} saved successfully")
        return FeedbackResponse(
            success=True, message="Feedback recorded", feedback_id=feedback_id
        )
    except Exception as e:
        print(f"[API ERROR] Failed to save feedback: {e}")
        raise HTTPException(status_code=500, detail=f"Failed to save feedback: {str(e)}")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=5555)

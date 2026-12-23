"""S3-compatible preview backend.

This module imports ``boto3``/``botocore`` at import time, so the package
``__init__`` loads it lazily only when the ``s3`` backend is actually used.
"""

import logging
from typing import BinaryIO

from django.conf import settings
from django.core.exceptions import ImproperlyConfigured

try:
    import boto3
    from botocore.client import BaseClient
    from botocore.config import Config
    from botocore.exceptions import BotoCoreError, ClientError
except ImportError as exc:
    raise ImproperlyConfigured(
        "boto3 is required for the S3 preview backend "
        "(install the 'polyfile[s3]' extra).",
    ) from exc

from polyfile.apps.storage.preview_backends.base import (
    PREVIEW_CONTENT_TYPE,
    PreviewBackend,
    PreviewBackendError,
    PreviewRedirect,
    PreviewResource,
    PreviewStream,
)

logger = logging.getLogger(__name__)

_S3_CLIENT_CACHE: dict[tuple, BaseClient] = {}


def _get_s3_client(
    endpoint_url: str,
    region: str,
    access_key: str,
    secret_key: str,
    addressing_style: str,
) -> BaseClient:
    """Create (and cache by config) one boto3 S3 client."""
    cache_key = (endpoint_url, region, access_key, secret_key, addressing_style)
    client = _S3_CLIENT_CACHE.get(cache_key)
    if client is not None:
        return client
    kwargs: dict = {}
    if endpoint_url:
        kwargs["endpoint_url"] = endpoint_url
    if region:
        kwargs["region_name"] = region
    if access_key:
        kwargs["aws_access_key_id"] = access_key
        kwargs["aws_secret_access_key"] = secret_key
    if addressing_style != "auto":
        kwargs["config"] = Config(s3={"addressing_style": addressing_style})
    client = boto3.client("s3", **kwargs)
    _S3_CLIENT_CACHE[cache_key] = client
    return client


def _is_not_found(exc: ClientError) -> bool:
    error = exc.response.get("Error", {})
    code = str(error.get("Code", ""))
    status = exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode")
    return code in ("404", "NoSuchKey", "NotFound") or status == 404


class S3PreviewBackend(PreviewBackend):
    """Stores previews in an S3-compatible bucket under a key prefix."""

    name = "s3"

    def __init__(self) -> None:
        self.bucket = settings.POLYFILE_PREVIEW_S3_BUCKET
        if not self.bucket:
            raise ImproperlyConfigured(
                "POLYFILE_PREVIEW_S3_BUCKET is required for the S3 preview backend.",
            )
        style = settings.POLYFILE_PREVIEW_S3_ADDRESSING_STYLE
        if style not in ("auto", "path", "virtual"):
            raise ImproperlyConfigured(
                f"Unknown POLYFILE_PREVIEW_S3_ADDRESSING_STYLE: {style!r}",
            )
        self.addressing_style = style
        prefix = settings.POLYFILE_PREVIEW_S3_PREFIX.strip("/")
        self.prefix = f"{prefix}/" if prefix else ""

    def object_name(self, content_key: str, variant: str) -> str:
        return self.prefix + super().object_name(content_key, variant)

    def _client(self) -> BaseClient:
        return _get_s3_client(
            settings.POLYFILE_PREVIEW_S3_ENDPOINT_URL,
            settings.POLYFILE_PREVIEW_S3_REGION,
            settings.POLYFILE_PREVIEW_S3_ACCESS_KEY_ID,
            settings.POLYFILE_PREVIEW_S3_SECRET_ACCESS_KEY,
            self.addressing_style,
        )

    def get(self, name: str) -> PreviewResource | None:
        if settings.POLYFILE_PREVIEW_S3_REDIRECT:
            ttl = max(1, int(settings.POLYFILE_PREVIEW_S3_URL_TTL.total_seconds()))
            try:
                url = self._client().generate_presigned_url(
                    "get_object",
                    Params={"Bucket": self.bucket, "Key": name},
                    ExpiresIn=ttl,
                )
            except (ClientError, BotoCoreError):
                logger.warning("Could not sign preview URL %s", name, exc_info=True)
                return None
            return PreviewRedirect(url)
        try:
            response = self._client().get_object(Bucket=self.bucket, Key=name)
        except ClientError as exc:
            if not _is_not_found(exc):
                logger.warning("Could not read preview object %s", name, exc_info=True)
            return None
        except BotoCoreError:
            logger.warning("Could not read preview object %s", name, exc_info=True)
            return None
        return PreviewStream(response["Body"])

    def save(self, name: str, content: BinaryIO) -> int:
        data = content.read()
        try:
            self._client().put_object(
                Bucket=self.bucket,
                Key=name,
                Body=data,
                ContentType=PREVIEW_CONTENT_TYPE,
            )
        except (ClientError, BotoCoreError) as exc:
            raise PreviewBackendError(f"Could not store preview {name!r}: {exc}") from exc
        return len(data)

    def delete(self, name: str) -> None:
        try:
            self._client().delete_object(Bucket=self.bucket, Key=name)
        except (ClientError, BotoCoreError) as exc:
            raise PreviewBackendError(f"Could not delete preview {name!r}: {exc}") from exc

    def exists(self, name: str) -> bool:
        try:
            self._client().head_object(Bucket=self.bucket, Key=name)
        except ClientError as exc:
            if not _is_not_found(exc):
                logger.warning("Could not check preview object %s", name, exc_info=True)
            return False
        except BotoCoreError:
            logger.warning("Could not check preview object %s", name, exc_info=True)
            return False
        return True

    def size(self, name: str) -> int:
        try:
            response = self._client().head_object(Bucket=self.bucket, Key=name)
        except ClientError as exc:
            if _is_not_found(exc):
                raise FileNotFoundError(name) from exc
            raise PreviewBackendError(f"Could not stat preview {name!r}: {exc}") from exc
        except BotoCoreError as exc:
            raise PreviewBackendError(f"Could not stat preview {name!r}: {exc}") from exc
        return int(response.get("ContentLength", 0))

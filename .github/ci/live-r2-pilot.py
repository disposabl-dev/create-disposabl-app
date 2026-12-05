"""Use the existing R2 publisher credentials without exporting those credentials."""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import urlopen

import boto3
from botocore.config import Config

operation = os.environ["PILOT_OPERATION"]
name = os.environ["PILOT_OBJECT"]
if not re.fullmatch(r"[0-9a-f]{24}-(probe|android|pair)", name):
    raise SystemExit("Invalid pilot object name")
key = f"v2/ci/device-pilot/{name}.bin"
endpoint = os.environ["R2_ENDPOINT"]
bucket = os.environ["R2_BUCKET"]
if not re.fullmatch(r"https://[a-f0-9]{32}\.r2\.cloudflarestorage\.com/?", endpoint):
    raise SystemExit("Unexpected R2 endpoint for the existing Exact cache.")
api = boto3.client("s3", endpoint_url=endpoint, region_name="auto",
    aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"],
    aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"],
    config=Config(signature_version="s3v4", s3={"addressing_style": "path"},
        request_checksum_calculation="when_required", response_checksum_validation="when_required"))
object_args = {"Bucket": bucket, "Key": key}
result = {"key": key}
if operation == "probe":
    fixture = os.urandom(1024 * 1024)
    api.put_object(**object_args, Body=fixture)
    got = api.get_object(**object_args)["Body"].read()
    if got != fixture:
        raise RuntimeError("R2 probe digest mismatch")
    result["bytes"] = len(got)
    result["sha256"] = hashlib.sha256(got).hexdigest()
    public_origin = "https://pub-f4c4a6b85d864ef19dbe7298c3a06658.r2.dev"
    try:
        with urlopen(f"{public_origin}/{key}", timeout=8) as received:
            result["publiclyServed"] = received.read() == fixture
    except HTTPError as err:
        if err.code not in (403, 404):
            raise
        result["publiclyServed"] = False
    api.delete_object(**object_args)
    print(f"Live R2 write, read, and cleanup passed ({len(got)} bytes). Public origin served probe: {result['publiclyServed']}")
elif operation == "begin":
    size = int(os.environ["PILOT_BYTES"])
    if not 0 < size <= 24 * 1024**3:
        raise SystemExit("Invalid pilot ciphertext size")
    if size <= 4 * 1024**3:
        result["put"] = api.generate_presigned_url("put_object", Params=object_args, ExpiresIn=1200)
        result["get"] = api.generate_presigned_url("get_object", Params=object_args, ExpiresIn=7200)
    else:
        upload = api.create_multipart_upload(**object_args)["UploadId"]
        result["upload"] = upload
        width = 128 * 1024 * 1024
        result["parts"] = []
        for offset in range(0, size, width):
            number = offset // width + 1
            url = api.generate_presigned_url("upload_part", Params={
                **object_args, "UploadId": upload, "PartNumber": number,
            }, ExpiresIn=1800)
            result["parts"].append({"part": number, "offset": offset, "size": min(width, size - offset), "url": url})
    print(f"Prepared scoped live R2 transfer for {size} bytes.")
elif operation == "complete":
    data = json.loads(base64.b64decode(os.environ["PILOT_MULTIPART"], validate=True))
    parts = data["parts"]
    if not 1 <= len(parts) <= 201:
        raise SystemExit("Invalid multipart receipt")
    api.complete_multipart_upload(**object_args, UploadId=data["upload"], MultipartUpload={"Parts": parts})
    result["bytes"] = api.head_object(**object_args)["ContentLength"]
    result["get"] = api.generate_presigned_url("get_object", Params=object_args, ExpiresIn=7200)
    print(f"Completed live R2 multipart object ({result['bytes']} bytes).")
elif operation == "read":
    result["bytes"] = api.head_object(**object_args)["ContentLength"]
    result["get"] = api.generate_presigned_url("get_object", Params=object_args, ExpiresIn=7200)
    print(f"Renewed scoped live R2 read access for {result['bytes']} bytes.")
elif operation == "delete":
    if os.environ["PILOT_MULTIPART"]:
        api.abort_multipart_upload(**object_args, UploadId=os.environ["PILOT_MULTIPART"])
    api.delete_object(**object_args)
    print("Cleaned up the isolated pilot object.")
else:
    raise SystemExit("Unexpected R2 pilot operation.")

with tempfile.TemporaryDirectory() as directory:
    folder = Path(directory)
    cert = folder / "recipient.pem"
    cert.write_bytes(base64.b64decode(os.environ["PILOT_CERT"], validate=True))
    body = folder / "receipt.json"
    body.write_text(json.dumps(result))
    subprocess.run(["openssl", "cms", "-encrypt", "-aes-256-gcm", "-binary",
        "-outform", "DER", "-in", str(body), "-out",
        str(Path(os.environ["RUNNER_TEMP"]) / "r2-pilot-grants.der"), str(cert)], check=True)

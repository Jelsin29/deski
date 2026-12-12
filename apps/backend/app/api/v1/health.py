from fastapi import APIRouter, Request, Response

from app.core.profile_token import CHALLENGE_HEADER, PROOF_HEADER, server_proof

router = APIRouter()


@router.get("/health", tags=["health"])
async def health(request: Request, response: Response) -> dict[str, str]:
    token = getattr(request.app.state, "profile_token", None)
    challenge = request.headers.get(CHALLENGE_HEADER)
    if token is not None and challenge is not None:
        proof = server_proof(token, challenge)
        if proof is not None:
            response.headers[PROOF_HEADER] = proof
    return {"status": "ok"}

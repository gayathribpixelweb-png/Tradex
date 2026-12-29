
def split_text(
    text: str,
    chunk_size: int = 800,
    overlap: int = 150
):
    if chunk_size <= 0:
        raise ValueError("chunk_size must be greater than zero")

    if overlap < 0 or overlap >= chunk_size:
        raise ValueError(
            "overlap must be non-negative and smaller than chunk_size"
        )

    words = text.split()

    if not words:
        return []

    chunks = []
    current_chunk = []
    current_length = 0

    for word in words:
        additional_length = len(word) + (1 if current_chunk else 0)

        if current_length + additional_length > chunk_size:
            if current_chunk:
                chunks.append(" ".join(current_chunk))

            # Retain overlapping words
            overlap_words = []
            overlap_length = 0

            for previous_word in reversed(current_chunk):
                word_length = len(previous_word) + (
                    1 if overlap_words else 0
                )

                if overlap_length + word_length > overlap:
                    break

                overlap_words.insert(0, previous_word)
                overlap_length += word_length

            current_chunk = overlap_words
            current_length = len(" ".join(current_chunk))

        current_chunk.append(word)
        current_length = len(" ".join(current_chunk))

    if current_chunk:
        chunks.append(" ".join(current_chunk))

    return chunks


if __name__ == "__main__":
    sample_text = """
    Bitcoin is a decentralized digital currency.
    It operates using blockchain technology.
    Ethereum is a blockchain platform that supports
    smart contracts and decentralized applications.
    """

    chunks = split_text(
        sample_text,
        chunk_size=80,
        overlap=20
    )

    print("\n========== CHUNKING TEST ==========")
    print("Total chunks:", len(chunks))

    for index, chunk in enumerate(chunks, start=1):
        print(f"\nChunk {index}:")
        print(chunk)

package main

import "context"

// Notes 负责划线与卡片。
type Notes struct{}

func (Notes) SaveHighlight(ctx context.Context, input SaveHighlightInput) (Highlight, error) {
	if input.ID == nil && input.Location.CFI != nil {
		existing, err := findHighlightByCFI(input.BookID, *input.Location.CFI)
		if err != nil {
			return Highlight{}, err
		}
		if existing != nil {
			return *existing, nil
		}
	}
	id := newID("hl")
	if input.ID != nil {
		id = *input.ID
	}
	color := "yellow"
	if input.Color != nil {
		color = *input.Color
	}
	h := Highlight{
		ID:        id,
		BookID:    input.BookID,
		Location:  input.Location,
		Text:      input.Text,
		Color:     color,
		CreatedAt: nowSeconds(),
	}
	if err := insertHighlight(h); err != nil {
		return Highlight{}, err
	}
	return h, nil
}

func (Notes) ListHighlights(ctx context.Context, bookID *string) ([]Highlight, error) {
	return listHighlights(bookID)
}

func (Notes) DeleteHighlight(ctx context.Context, id string) error {
	return deleteHighlight(id)
}

// SetHighlightColor 改一条划线的颜色；只影响显示，不动位置和文字。
func (Notes) SetHighlightColor(ctx context.Context, id, color string) error {
	return setHighlightColor(id, color)
}

// SetHighlightComment 写下或清除一条划线的评论；comment 为空串时删除评论。
func (Notes) SetHighlightComment(ctx context.Context, id, comment string) error {
	return setHighlightComment(id, comment)
}

func (Notes) SaveCard(ctx context.Context, input SaveCardInput) (Card, error) {
	now := nowSeconds()
	createdAt := now
	id := newID("card")
	if input.ID != nil {
		id = *input.ID
		if existing, ok := getCardCreatedAt(id); ok {
			createdAt = existing
		}
	}
	card := Card{
		ID:            id,
		Type:          input.Type,
		Title:         input.Title,
		Body:          input.Body,
		Quote:         input.Quote,
		QuoteLocation: input.QuoteLocation,
		ImageRelPath:  input.ImageRelPath,
		SourceBookID:  input.SourceBookID,
		CharacterName: input.CharacterName,
		Origin:        input.Origin,
		CreatedAt:     createdAt,
		UpdatedAt:     now,
	}
	if err := upsertCard(card); err != nil {
		return Card{}, err
	}
	return card, nil
}

func (Notes) ListCards(ctx context.Context) ([]Card, error) {
	return listCards()
}

func (Notes) DeleteCard(ctx context.Context, id string) error {
	return deleteCard(id)
}

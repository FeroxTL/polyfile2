"""Admin widgets for byte-sized quota limits.

``SizeInput`` renders the real field as a hidden input that always holds whole
bytes and is marked with ``data-size-unit-select`` for a small static script.
The script (``quota/js/size_widget.js``) builds a nameless visible number
input and a unit selector (B/KB/MB/GB/TB) next to it and keeps the hidden
field in sync on every keystroke, so the displayed value never jumps and no
submit-time conversion is needed.

Without JavaScript the visible controls do not appear and the hidden field is
not editable — the widget is a progressive enhancement and the project treats
JavaScript as available in the admin. Server-side ``MinValueValidator(0)``
remains the last line of defence against negative values.
"""

from django import forms


class SizeInput(forms.NumberInput):
    """Hidden byte field with an admin-visible label.

    The real control is ``<input type=\"hidden\">`` (so only whole bytes are
    submitted), but the widget reports ``is_hidden=False`` so Django admin
    still renders the form row and label. ``size_widget.js`` then builds the
    visible number input + unit selector next to it.
    """

    class Media:
        js = ("quota/js/size_widget.js",)

    def build_attrs(self, base_attrs: dict, extra_attrs: dict | None = None) -> dict:
        attrs = super().build_attrs(base_attrs, extra_attrs)
        attrs["data-size-unit-select"] = "1"
        return attrs

    def get_context(self, name: str, value: int | str | None, attrs: dict) -> dict:
        context = super().get_context(name, value, attrs)
        # Keep input_type as "number" (is_hidden stays False) but force the
        # rendered <input> to be type="hidden" so only bytes are submitted.
        context["widget"]["type"] = "hidden"
        return context
